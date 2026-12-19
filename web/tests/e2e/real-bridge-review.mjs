import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { URL, URLSearchParams } from 'node:url';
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
const EXPECTED_GH_VIEW_FIELDS =
  'state,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,comments,reviews,headRefName';
const EXPECTED_409_CONSOLE_MESSAGE =
  /Failed to load resource: the server responded with a status of 409/;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\"'\"'")}'`;
}

function writePrivateFile(file, content) {
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function installFakeTools(
  binDir,
  { ghModeFile, ghViewModeFile, ghViewFixtureFile, ghViewErrorFile, ghCallsFile }
) {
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
VIEW_MODE="ok"
if [ -f ${shellQuote(ghViewModeFile)} ]; then
  IFS= read -r VIEW_MODE < ${shellQuote(ghViewModeFile)} || VIEW_MODE="ok"
fi
{
  printf 'CALL\\n'
  for arg in "$@"; do
    printf 'ARG_BEGIN\\n%s\\nARG_END\\n' "$arg"
  done
} >> ${shellQuote(ghCallsFile)}
if [ "$#" -ge 2 ] && [ "$1" = "pr" ] && [ "$2" = "create" ]; then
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
fi
if [ "$#" -ge 2 ] && [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  case "$VIEW_MODE" in
    ok)
      if [ -f ${shellQuote(ghViewFixtureFile)} ]; then
        cat ${shellQuote(ghViewFixtureFile)}
        exit 0
      fi
      printf '%s\\n' 'fake gh pr view failure: missing test fixture' >&2
      exit 1
      ;;
    fail)
      if [ -f ${shellQuote(ghViewErrorFile)} ]; then
        cat ${shellQuote(ghViewErrorFile)} >&2
      else
        printf '%s\\n' 'fake gh pr view failure: simulated outage' >&2
      fi
      exit 1
      ;;
    *)
      printf '%s\\n' "fake gh pr view failure: unsupported test mode $VIEW_MODE" >&2
      exit 1
      ;;
  esac
fi
printf '%s\\n' 'fake gh failure: unsupported invocation' >&2
exit 2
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

function isGhPrCreateCall(call) {
  return call[0] === 'pr' && call[1] === 'create';
}

function isGhPrViewCall(call) {
  return call[0] === 'pr' && call[1] === 'view';
}

function assertGhViewCallArgs(call, label) {
  assert.deepEqual(
    call,
    ['pr', 'view', EXPECTED_PR_URL, '--json', EXPECTED_GH_VIEW_FIELDS],
    `${label} gh pr view 参数不一致`
  );
}

function assertTextExcludes(text, forbiddenValues, label) {
  const body = String(text || '');
  for (const [index, value] of forbiddenValues.entries()) {
    assert.ok(value && !body.includes(value), `${label} 泄露了受控测试文本（第 ${index + 1} 项）`);
  }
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
      pathname: parsed.pathname,
      search: parsed.search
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
      search: parsed.search,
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

async function waitForObservedResponses(
  observedResponses,
  method,
  pathMatcher,
  expectedStatus,
  minimumCount,
  label,
  timeout = 5000
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const matches = observedResponses.filter(
      (entry) =>
        entry.method === method &&
        pathMatches(entry.pathname, pathMatcher) &&
        (expectedStatus === null || entry.status === expectedStatus)
    );
    if (matches.length >= minimumCount) return matches;
    await delay(25);
  }
  throw new Error(
    `${label} 超时：未观察到 ${method} ${String(pathMatcher)}${expectedStatus === null ? '' : ` HTTP ${expectedStatus}`}`
  );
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
  await page.goto(`${serverUrl}?run=${encodeURIComponent(runId)}&legacy=1`, {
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

async function clickPrWatchCheck(page, bridgeBase, watchPanel, watchId, label) {
  const responsePromise = waitForBridgeResponse(
    page,
    bridgeBase,
    'POST',
    `/pr-watches/${watchId}/check`,
    20_000
  );
  return holdBridgeRequest(
    page,
    bridgeBase,
    'POST',
    `/pr-watches/${watchId}/check`,
    `${label}检查`,
    async () => {
      await watchPanel.getByTestId('pr-watch-check').click();
      return responsePromise;
    },
    async () => {
      const busy = watchPanel.getByTestId('pr-watch-check');
      await waitForText(busy, /检查中…/, `${label}检查处理中态`);
      assert.equal(await busy.isDisabled(), true, `${label}检查处理中按钮未禁用`);
      assert.equal(await busy.getAttribute('aria-busy'), 'true', `${label}检查缺少 aria-busy`);
      for (const testId of ['pr-watch-toggle', 'pr-watch-refresh', 'pr-watch-delete']) {
        assert.equal(
          await watchPanel.getByTestId(testId).isDisabled(),
          true,
          `${label}检查处理中 ${testId} 未禁用`
        );
      }
      await busy.evaluate((button) => {
        button.dispatchEvent(
          new globalThis.MouseEvent('click', { bubbles: true, cancelable: true })
        );
      });
    }
  );
}

async function clickPrWatchToggle(page, bridgeBase, watchPanel, watchId, busyText, label) {
  const responsePromise = waitForBridgeResponse(
    page,
    bridgeBase,
    'POST',
    `/pr-watches/${watchId}/toggle`,
    20_000
  );
  return holdBridgeRequest(
    page,
    bridgeBase,
    'POST',
    `/pr-watches/${watchId}/toggle`,
    `${label}切换`,
    async () => {
      await watchPanel.getByTestId('pr-watch-toggle').click();
      return responsePromise;
    },
    async () => {
      const busy = watchPanel.getByTestId('pr-watch-toggle');
      await waitForText(busy, busyText, `${label}切换处理中态`);
      assert.equal(await busy.isDisabled(), true, `${label}切换处理中按钮未禁用`);
      assert.equal(await busy.getAttribute('aria-busy'), 'true', `${label}切换缺少 aria-busy`);
      for (const testId of ['pr-watch-check', 'pr-watch-refresh', 'pr-watch-delete']) {
        assert.equal(
          await watchPanel.getByTestId(testId).isDisabled(),
          true,
          `${label}切换处理中 ${testId} 未禁用`
        );
      }
      await busy.evaluate((button) => {
        button.dispatchEvent(
          new globalThis.MouseEvent('click', { bubbles: true, cancelable: true })
        );
      });
    }
  );
}

async function clickPrWatchRefresh(page, bridgeBase, watchPanel, watchId, label) {
  const responsePromise = waitForBridgeResponse(
    page,
    bridgeBase,
    'GET',
    `/pr-watches/${watchId}`,
    20_000
  );
  return holdBridgeRequest(
    page,
    bridgeBase,
    'GET',
    `/pr-watches/${watchId}`,
    `${label}刷新`,
    async () => {
      await watchPanel.getByTestId('pr-watch-refresh').click();
      return responsePromise;
    },
    async () => {
      const busy = watchPanel.getByTestId('pr-watch-refresh');
      await waitForText(busy, /刷新中…/, `${label}刷新处理中态`);
      assert.equal(await busy.isDisabled(), true, `${label}刷新处理中按钮未禁用`);
      assert.equal(await busy.getAttribute('aria-busy'), 'true', `${label}刷新缺少 aria-busy`);
      for (const testId of ['pr-watch-check', 'pr-watch-toggle', 'pr-watch-delete']) {
        assert.equal(
          await watchPanel.getByTestId(testId).isDisabled(),
          true,
          `${label}刷新处理中 ${testId} 未禁用`
        );
      }
      await busy.evaluate((button) => {
        button.dispatchEvent(
          new globalThis.MouseEvent('click', { bubbles: true, cancelable: true })
        );
      });
    }
  );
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
  const ghViewModeFile = path.join(tempRoot, 'gh-view-mode');
  const ghViewFixtureFile = path.join(tempRoot, 'gh-view.json');
  const ghViewErrorFile = path.join(tempRoot, 'gh-view-error.txt');
  const ghCallsFile = path.join(tempRoot, 'gh-calls.log');
  const ghConfigDir = path.join(tempRoot, 'gh-config');
  const prWatchStateFile = path.join(stateDir, 'pr-watches.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-review-shots-'));

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(ghConfigDir, { recursive: true, mode: 0o700 });
  writePrivateFile(providersFile, '{}\n');
  writePrivateFile(ghModeFile, 'fail\n');
  writePrivateFile(ghViewModeFile, 'ok\n');
  writePrivateFile(
    ghViewFixtureFile,
    `${JSON.stringify(
      {
        state: 'OPEN',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        reviewDecision: 'APPROVED',
        statusCheckRollup: [],
        comments: [],
        reviews: [],
        headRefName: 'review-e2e-placeholder'
      },
      null,
      2
    )}\n`
  );
  writePrivateFile(ghViewErrorFile, 'fake gh pr view failure: simulated outage\n');
  writePrivateFile(ghCallsFile, '');
  assert.equal(fs.statSync(providersFile).mode & 0o777, 0o600, '空 providers 文件权限不是 0600');

  const sessionToken = randomBytes(32).toString('hex');
  writePrivateFile(path.join(stateDir, 'browser-session.token'), `${sessionToken}\n`);
  installFakeTools(binDir, {
    ghModeFile,
    ghViewModeFile,
    ghViewFixtureFile,
    ghViewErrorFile,
    ghCallsFile
  });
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
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AO_PR_WATCH_AUTOPOLL: '0',
    GH_CONFIG_DIR: ghConfigDir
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
  const observedRequests = [];
  const observedResponses = [];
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

    globalThis.console.log('1/11 创建真实等待审核 Run 并校验真实 diff');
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

    globalThis.console.log('2/11 390px 打开 Changes 与提交弹窗，验证取消不发请求');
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

    globalThis.console.log('3/11 UI 确认提交，校验 mergeCommit、持久化与刷新后状态');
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

    globalThis.console.log('4/11 通过 PushConfirm 推送并核对临时裸远端');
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

    globalThis.console.log('5/11 390px 创建 PR：取消、空标题、真实 409、失败保留输入与成功重试');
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

    globalThis.console.log('6/11 PR 看护：真实 GET 加载、开启、持久化与 0600 状态文件');
    let watchPanel = changes.getByTestId('pr-watch-panel');
    await waitForVisibleText(watchPanel, 'PR 看护面板');
    const startWatchButton = watchPanel.getByTestId('pr-watch-start');
    await waitForVisibleText(startWatchButton, 'pr-watch-start 开启按钮');
    assert.match((await startWatchButton.textContent()) || '', /开启 PR 看护/);
    const initialWatchListResponses = await waitForObservedResponses(
      observedResponses,
      'GET',
      '/pr-watches',
      200,
      1,
      'PR 看护初始列表加载'
    );
    assert.equal(
      new URLSearchParams(initialWatchListResponses.at(-1).search).get('runId'),
      orchestrationRunId,
      'PR 看护初始 GET 未绑定当前 runId'
    );
    assert.equal(
      await watchPanel.getByTestId('pr-watch-card').count(),
      0,
      '无 watch 时不应出现 pr-watch-card'
    );
    assert.equal(readGhCalls(ghCallsFile).length, 2, '开启看护前 gh 调用次数异常');

    const watchCreateResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      '/pr-watches',
      20_000
    );
    const watchCreateResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      '/pr-watches',
      '开启 PR 看护',
      async () => {
        await startWatchButton.click();
        return watchCreateResponsePromise;
      },
      async () => {
        const creating = watchPanel.getByTestId('pr-watch-start');
        await waitForText(creating, /开启中…/, '开启 PR 看护处理中态');
        assert.equal(await creating.isDisabled(), true, '开启 PR 看护处理中按钮未禁用');
        assert.equal(await creating.getAttribute('aria-busy'), 'true');
        await creating.evaluate((button) => {
          button.dispatchEvent(
            new globalThis.MouseEvent('click', { bubbles: true, cancelable: true })
          );
        });
      }
    );
    assertResponseStatus(watchCreateResponse, 'UI 开启 PR 看护', 201);
    const createdWatchPayload = await watchCreateResponse.json();
    const createdWatch = createdWatchPayload.watch || {};
    const watchId = createdWatch.id;
    assert.match(String(watchId), /^pw-[0-9a-f]{12}$/, '创建 PR 看护未返回合法 watch.id');
    assert.equal(createdWatch.runId, orchestrationRunId);
    assert.equal(createdWatch.codeRunId, codeRunId);
    assert.equal(createdWatch.prUrl, EXPECTED_PR_URL);
    assert.equal(createdWatch.branch, branch);
    assert.equal(createdWatch.enabled, true);

    const watchCard = watchPanel.getByTestId('pr-watch-card');
    await waitForVisibleText(watchCard, 'PR 看护卡片');
    assert.equal(await watchCard.getAttribute('data-watch-id'), watchId);
    assert.equal(await watchCard.getAttribute('data-enabled'), 'true');
    assert.match((await watchCard.textContent()) || '', /看护中/);
    const watchStartNotice = await waitForText(
      watchPanel.getByTestId('pr-watch-notice'),
      /已开启 PR 看护/,
      'PR 看护开启提示'
    );
    assert.match((await watchStartNotice.textContent()) || '', /已开启 PR 看护/);
    assert.equal(await watchPanel.getByTestId('pr-watch-start').count(), 0);
    assert.equal(
      countRequests(observedRequests, 'POST', '/pr-watches'),
      1,
      '开启 PR 看护请求次数不是 1（可能重复提交）'
    );

    const persistedWatchList = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches?runId=${encodeURIComponent(orchestrationRunId)}`
      ),
      '读取持久化 PR 看护列表',
      200
    );
    assert.equal(persistedWatchList.watches?.length, 1, '持久化 PR 看护数量不是 1');
    const persistedWatch = persistedWatchList.watches[0];
    assert.equal(persistedWatch.id, watchId);
    assert.equal(persistedWatch.runId, orchestrationRunId);
    assert.equal(persistedWatch.codeRunId, codeRunId);
    assert.equal(persistedWatch.prUrl, EXPECTED_PR_URL);
    assert.equal(persistedWatch.branch, branch);
    assert.equal(persistedWatch.enabled, true);
    assert.ok(fs.existsSync(prWatchStateFile), '临时 state 中缺少 pr-watches.json');
    assert.equal(
      fs.statSync(prWatchStateFile).mode & 0o777,
      0o600,
      'pr-watches.json 文件权限不是 0600'
    );
    const watchStateOnDisk = JSON.parse(fs.readFileSync(prWatchStateFile, 'utf8'));
    assert.equal(watchStateOnDisk.watches?.length, 1, 'pr-watches.json 未持久化刚创建的 watch');
    assert.equal(watchStateOnDisk.watches[0].id, watchId);

    globalThis.console.log(
      '7/11 PR 看护检查：失败检查/计数/board 模式不唤醒，评论正文与假密钥不外泄'
    );
    const commentBodySentinel = `PR-WATCH-COMMENT-BODY-${runTag}`;
    const commentFakeSecret = `ghp_${randomBytes(12).toString('hex')}`;
    const viewFailureFakeSecret = `ghp_${randomBytes(12).toString('hex')}`;
    const viewFailureTail = `PR-WATCH-VIEW-TAIL-${runTag}`;
    const forbiddenCommentValues = [commentBodySentinel, commentFakeSecret];
    const forbiddenViewFailureValues = [viewFailureFakeSecret, viewFailureTail];
    const failingChecksFixture = {
      url: EXPECTED_PR_URL,
      number: 7,
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'REVIEW_REQUIRED',
      statusCheckRollup: [
        {
          __typename: 'CheckRun',
          name: 'ci/unit',
          status: 'COMPLETED',
          conclusion: 'FAILURE',
          detailsUrl: 'https://example.test/checks/unit'
        },
        {
          __typename: 'CheckRun',
          name: 'ci/e2e',
          status: 'IN_PROGRESS',
          conclusion: null
        }
      ],
      comments: [
        {
          author: { login: 'review-bot' },
          body: `禁止保存的评论正文 ${commentBodySentinel} api_key=${commentFakeSecret}`
        }
      ],
      reviews: [],
      headRefName: branch
    };
    writePrivateFile(ghViewFixtureFile, `${JSON.stringify(failingChecksFixture, null, 2)}\n`);
    writePrivateFile(ghViewModeFile, 'ok\n');

    const runSnapshotForWatch = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}`
      ),
      '读取 PR 看护关联 Run 模式',
      200
    );
    assert.equal(
      runSnapshotForWatch.run?.mode,
      'board',
      '当前审阅闭环 E2E Run 不是预期 board 模式'
    );
    assert.equal(
      String(runSnapshotForWatch.run?.coordinatorCmd || ''),
      '',
      'board Run 不应伪造协调者命令'
    );

    const firstCheckResponse = await clickPrWatchCheck(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      '首次'
    );
    assertResponseStatus(firstCheckResponse, 'PR 看护首次检查', 200);
    const firstCheckPayload = await firstCheckResponse.json();
    assert.equal(firstCheckPayload.check?.ok, true);
    assert.equal(firstCheckPayload.check?.action?.triggered, false);
    assert.equal(firstCheckPayload.check?.action?.reason, 'run_not_coordinator');
    assert.match(
      String(firstCheckPayload.check?.action?.fingerprint || ''),
      /^[0-9a-f]{16}$/,
      '首次检查缺少动作指纹'
    );
    assert.equal(firstCheckPayload.watch?.lastActionInfo?.reason, 'run_not_coordinator');
    assert.equal(firstCheckPayload.watch?.lastError || '', '');
    assert.equal(firstCheckPayload.watch?.commentsSeen, 1);
    assert.deepEqual(firstCheckPayload.watch?.lastStatus?.checks, {
      total: 2,
      passing: 0,
      failing: 1,
      pending: 1,
      skipped: 0
    });
    assert.deepEqual(
      (firstCheckPayload.watch?.lastStatus?.failingChecks || []).map((row) => row.name),
      ['ci/unit']
    );
    assert.equal(firstCheckPayload.watch?.lastStatus?.commentsCount, 1);
    assert.equal(firstCheckPayload.watch?.lastStatus?.reviewsCount, 0);
    assert.equal(
      Object.hasOwn(firstCheckPayload.watch?.lastStatus || {}, 'comments'),
      false,
      'watch.lastStatus 不应保存 comments 数组'
    );
    assertTextExcludes(JSON.stringify(firstCheckPayload), forbiddenCommentValues, '首次检查响应');

    const checksAfterFirstCheck = watchPanel.getByTestId('pr-watch-checks');
    await waitForText(checksAfterFirstCheck, /失败 1/, 'PR 看护失败计数');
    const checksText = (await checksAfterFirstCheck.textContent()) || '';
    assert.match(checksText, /总计 2/);
    assert.match(checksText, /通过 0/);
    assert.match(checksText, /失败 1/);
    assert.match(checksText, /等待 1/);
    assert.match(checksText, /跳过 0/);
    const failingChecksElement = watchPanel.getByTestId('pr-watch-failing-checks');
    await waitForVisibleText(failingChecksElement, 'PR 看护失败检查列表');
    assert.match((await failingChecksElement.textContent()) || '', /ci\/unit/);
    const statusText = (await watchPanel.getByTestId('pr-watch-status').textContent()) || '';
    assert.match(statusText, /开放中/);
    assert.match(statusText, /OPEN/);
    assert.match(statusText, /可合并/);
    assert.match(statusText, /MERGEABLE/);
    assert.match(statusText, /等待审阅/);
    assert.match(statusText, /REVIEW_REQUIRED/);
    const activityText = (await watchPanel.getByTestId('pr-watch-activity').textContent()) || '';
    assert.match(activityText, /评论 1/);
    assert.match(activityText, /审阅 0/);
    const firstNotice = watchPanel.getByTestId('pr-watch-notice');
    await waitForVisibleText(firstNotice, 'PR 看护首次检查提示');
    assert.match((await firstNotice.textContent()) || '', /当前 Run 没有协调者，未发送提醒/);
    const firstLastAction = watchPanel.getByTestId('pr-watch-last-action');
    await waitForVisibleText(firstLastAction, 'PR 看护最近动作');
    assert.match((await firstLastAction.textContent()) || '', /当前 Run 没有协调者，未发送提醒/);
    const watchCardText = (await watchCard.textContent()) || '';
    assertTextExcludes(watchCardText, forbiddenCommentValues, 'PR 看护卡片文本');

    const watchAfterFirstCheck = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}`
      ),
      '读取首次检查后的 PR 看护',
      200
    );
    assert.equal(watchAfterFirstCheck.watch?.lastStatus?.checks?.failing, 1);
    assert.equal(watchAfterFirstCheck.watch?.lastStatus?.commentsCount, 1);
    assertTextExcludes(
      JSON.stringify(watchAfterFirstCheck),
      forbiddenCommentValues,
      '真实 GET watch JSON'
    );
    assertTextExcludes(
      fs.readFileSync(prWatchStateFile, 'utf8'),
      forbiddenCommentValues,
      'pr-watches.json 状态文件'
    );

    const transcriptAfterFirstCheck = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}/transcript?light=1`
      ),
      '读取首次检查后的 bridge transcript/messages 响应',
      200
    );
    const transcriptText = JSON.stringify(transcriptAfterFirstCheck);
    assertTextExcludes(transcriptText, forbiddenCommentValues, 'bridge transcript/messages 响应');
    const watchQueueRowsAfterFirstCheck = [
      ...(Array.isArray(transcriptAfterFirstCheck.queue) ? transcriptAfterFirstCheck.queue : []),
      ...(Array.isArray(transcriptAfterFirstCheck.messageQueue)
        ? transcriptAfterFirstCheck.messageQueue
        : [])
    ].filter(
      (row) =>
        row &&
        (row.createdBy === 'pr-watch' ||
          row.source === 'pr-watch' ||
          String(row.requestId || '').startsWith('prwatch:'))
    );
    assert.equal(watchQueueRowsAfterFirstCheck.length, 0, 'board Run 不应收到 PR 看护唤醒消息');
    ghCalls = readGhCalls(ghCallsFile);
    assert.equal(ghCalls.length, 3, '首次 PR 看护检查后 gh 调用次数不是 3');
    assertGhViewCallArgs(ghCalls.at(-1), '首次检查');
    const watchFailingShot = path.join(artifactsDir, 'pr-watch-failing-1440.png');
    await page.screenshot({ path: watchFailingShot, fullPage: true });
    screenshotPaths.push(watchFailingShot);

    globalThis.console.log(
      '8/11 fake gh pr view 失败：HTTP 200 check.ok=false、脱敏截断与成功恢复'
    );
    const longViewFailure = `fake gh pr view failed: api_key=${viewFailureFakeSecret} ${'detail '.repeat(
      64
    )}${viewFailureTail}\n`;
    writePrivateFile(ghViewErrorFile, longViewFailure);
    writePrivateFile(ghViewModeFile, 'fail\n');
    const ghCallsBeforeViewFailure = readGhCalls(ghCallsFile).length;
    const viewFailureResponse = await clickPrWatchCheck(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      'gh 失败'
    );
    assertResponseStatus(viewFailureResponse, 'fake gh pr view 失败路径', 200);
    const viewFailurePayload = await viewFailureResponse.json();
    assert.equal(viewFailurePayload.check?.ok, false);
    assert.equal(viewFailurePayload.check?.code, 'gh_failed');
    assert.match(String(viewFailurePayload.check?.error || ''), /gh_failed/);
    assert.match(String(viewFailurePayload.check?.error || ''), /\[redacted\]/);
    assert.ok(
      String(viewFailurePayload.check?.error || '').length <= 300,
      'check.error 未截断到 300 字符'
    );
    assert.equal(viewFailurePayload.check?.action?.triggered, false);
    assert.equal(viewFailurePayload.watch?.lastErrorCode, 'gh_failed');
    assert.match(String(viewFailurePayload.watch?.lastError || ''), /gh_failed/);
    assert.match(String(viewFailurePayload.watch?.lastError || ''), /\[redacted\]/);
    assert.ok(
      String(viewFailurePayload.watch?.lastError || '').length <= 300,
      'watch.lastError 未截断到 300 字符'
    );
    assert.deepEqual(viewFailurePayload.watch?.lastStatus?.checks, {
      total: 2,
      passing: 0,
      failing: 1,
      pending: 1,
      skipped: 0
    });
    assertTextExcludes(
      JSON.stringify(viewFailurePayload),
      forbiddenViewFailureValues,
      'gh 失败响应'
    );
    const watchFailureAlert = watchPanel.getByTestId('pr-watch-error');
    await waitForVisibleText(watchFailureAlert, 'PR 看护 gh 失败提示');
    assert.equal(await watchFailureAlert.getAttribute('role'), 'alert');
    const watchFailureAlertText = (await watchFailureAlert.textContent()) || '';
    assert.match(watchFailureAlertText, /读取 PR 状态失败/);
    assert.match(watchFailureAlertText, /gh_failed/);
    assert.match(watchFailureAlertText, /\[redacted\]/);
    assertTextExcludes(watchFailureAlertText, forbiddenViewFailureValues, 'PR 看护错误提示');
    assert.equal(
      await watchPanel.getByTestId('pr-watch-card').count(),
      1,
      'gh 失败后看护卡片不应消失'
    );
    await waitForText(watchPanel.getByTestId('pr-watch-checks'), /失败 1/, 'gh 失败后保留失败检查');
    assert.match((await watchPanel.getByTestId('pr-watch-status').textContent()) || '', /开放中/);
    const retryableCheckButton = watchPanel.getByTestId('pr-watch-check');
    await waitForText(retryableCheckButton, /立即检查/, 'gh 失败后立即检查按钮恢复');
    assert.equal(await retryableCheckButton.isDisabled(), false, 'gh 失败后立即检查按钮不可用');
    assertTextExcludes(
      fs.readFileSync(prWatchStateFile, 'utf8'),
      forbiddenViewFailureValues,
      '失败后的 pr-watches.json'
    );
    const persistedFailedWatch = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}`
      ),
      '读取 gh 失败后的 PR 看护',
      200
    );
    assert.equal(persistedFailedWatch.watch?.lastErrorCode, 'gh_failed');
    assert.ok(
      String(persistedFailedWatch.watch?.lastError || '').length <= 300,
      '持久化 lastError 未截断'
    );
    assert.equal(persistedFailedWatch.watch?.lastStatus?.checks?.failing, 1);
    assert.equal(
      readGhCalls(ghCallsFile).length,
      ghCallsBeforeViewFailure + 1,
      'gh 失败检查后调用次数未增加 1'
    );
    const watchErrorShot = path.join(artifactsDir, 'pr-watch-error-1440.png');
    await page.screenshot({ path: watchErrorShot, fullPage: true });
    screenshotPaths.push(watchErrorShot);

    const healthyFixture = {
      url: EXPECTED_PR_URL,
      number: 7,
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
      statusCheckRollup: [
        {
          __typename: 'CheckRun',
          name: 'ci/unit',
          status: 'COMPLETED',
          conclusion: 'SUCCESS'
        },
        {
          __typename: 'CheckRun',
          name: 'ci/e2e',
          status: 'COMPLETED',
          conclusion: 'SUCCESS'
        }
      ],
      comments: [],
      reviews: [],
      headRefName: branch
    };
    writePrivateFile(ghViewFixtureFile, `${JSON.stringify(healthyFixture, null, 2)}\n`);
    writePrivateFile(ghViewModeFile, 'ok\n');
    const recoveryResponse = await clickPrWatchCheck(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      '恢复'
    );
    assertResponseStatus(recoveryResponse, 'PR 看护恢复检查', 200);
    const recoveryPayload = await recoveryResponse.json();
    assert.equal(recoveryPayload.check?.ok, true);
    assert.equal(recoveryPayload.check?.action?.triggered, false);
    assert.equal(recoveryPayload.check?.action?.reason, 'no_action');
    assert.equal(recoveryPayload.watch?.lastError || '', '');
    assert.equal(recoveryPayload.watch?.lastErrorCode || '', '');
    assert.deepEqual(recoveryPayload.watch?.lastStatus?.checks, {
      total: 2,
      passing: 2,
      failing: 0,
      pending: 0,
      skipped: 0
    });
    assert.equal(recoveryPayload.watch?.commentsSeen, 0);
    await waitForText(watchPanel.getByTestId('pr-watch-notice'), /无需处理/, 'PR 看护恢复提示');
    assert.equal(
      await watchPanel.getByTestId('pr-watch-error').count(),
      0,
      '成功恢复后 PR 看护错误提示未清除'
    );
    assert.equal(
      await watchPanel.getByTestId('pr-watch-last-error').count(),
      0,
      '成功恢复后 PR 看护持久化错误未清除'
    );
    const recoveredChecksText =
      (await watchPanel.getByTestId('pr-watch-checks').textContent()) || '';
    assert.match(recoveredChecksText, /通过 2/);
    assert.match(recoveredChecksText, /失败 0/);
    assert.match((await watchPanel.getByTestId('pr-watch-status').textContent()) || '', /已批准/);
    const recoveredWatch = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}`
      ),
      '读取恢复后的 PR 看护',
      200
    );
    assert.equal(recoveredWatch.watch?.lastError || '', '');
    assert.equal(recoveredWatch.watch?.lastErrorCode || '', '');
    assert.equal(recoveredWatch.watch?.lastStatus?.checks?.failing, 0);
    assert.equal(
      readGhCalls(ghCallsFile).length,
      ghCallsBeforeViewFailure + 2,
      '恢复检查后 gh 调用次数异常'
    );

    globalThis.console.log('9/11 暂停/恢复看护：暂停期间手动检查返回 watch_paused 且不派发');
    writePrivateFile(ghViewFixtureFile, `${JSON.stringify(failingChecksFixture, null, 2)}\n`);
    writePrivateFile(ghViewModeFile, 'ok\n');
    const ghCallsBeforeToggle = readGhCalls(ghCallsFile).length;
    const pauseResponse = await clickPrWatchToggle(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      /暂停中…/,
      '暂停看护'
    );
    assertResponseStatus(pauseResponse, 'UI 暂停 PR 看护', 200);
    const pausePayload = await pauseResponse.json();
    assert.equal(pausePayload.watch?.id, watchId);
    assert.equal(pausePayload.watch?.enabled, false);
    await waitForText(watchPanel.getByTestId('pr-watch-toggle'), /恢复看护/, '暂停后恢复看护按钮');
    const pausedCard = watchPanel.getByTestId('pr-watch-card');
    assert.equal(await pausedCard.getAttribute('data-enabled'), 'false');
    assert.match((await pausedCard.textContent()) || '', /已暂停/);
    await waitForText(watchPanel.getByTestId('pr-watch-notice'), /已暂停 PR 看护/, '暂停看护提示');
    const persistedPausedWatch = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}`
      ),
      '读取暂停后的 PR 看护',
      200
    );
    assert.equal(persistedPausedWatch.watch?.enabled, false);
    assert.equal(readGhCalls(ghCallsFile).length, ghCallsBeforeToggle, '暂停看护不应调用 gh');

    const pausedCheckResponse = await clickPrWatchCheck(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      '暂停期间'
    );
    assertResponseStatus(pausedCheckResponse, '暂停期间手动检查', 200);
    const pausedCheckPayload = await pausedCheckResponse.json();
    assert.equal(pausedCheckPayload.check?.ok, true);
    assert.equal(pausedCheckPayload.check?.action?.triggered, false);
    assert.equal(pausedCheckPayload.check?.action?.reason, 'watch_paused');
    assert.match(
      String(pausedCheckPayload.check?.action?.fingerprint || ''),
      /^[0-9a-f]{16}$/,
      '暂停检查缺少动作指纹'
    );
    assert.equal(pausedCheckPayload.watch?.enabled, false);
    assert.equal(pausedCheckPayload.watch?.lastActionInfo?.reason, 'watch_paused');
    assert.equal(pausedCheckPayload.watch?.commentsSeen, 0);
    assert.deepEqual(pausedCheckPayload.watch?.lastStatus?.checks, {
      total: 2,
      passing: 0,
      failing: 1,
      pending: 1,
      skipped: 0
    });
    assertTextExcludes(JSON.stringify(pausedCheckPayload), forbiddenCommentValues, '暂停检查响应');
    await waitForText(
      watchPanel.getByTestId('pr-watch-notice'),
      /看护已暂停/,
      '暂停期间手动检查提示'
    );
    await waitForText(
      watchPanel.getByTestId('pr-watch-last-action'),
      /看护已暂停/,
      '暂停期间最近动作'
    );
    assert.match((await watchPanel.getByTestId('pr-watch-checks').textContent()) || '', /失败 1/);
    const transcriptWhilePaused = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}/transcript?light=1`
      ),
      '读取暂停检查后的 bridge transcript/messages 响应',
      200
    );
    assertTextExcludes(
      JSON.stringify(transcriptWhilePaused),
      forbiddenCommentValues,
      '暂停检查后的 bridge transcript/messages 响应'
    );
    const pausedWatchQueueRows = [
      ...(Array.isArray(transcriptWhilePaused.queue) ? transcriptWhilePaused.queue : []),
      ...(Array.isArray(transcriptWhilePaused.messageQueue)
        ? transcriptWhilePaused.messageQueue
        : [])
    ].filter(
      (row) =>
        row &&
        (row.createdBy === 'pr-watch' ||
          row.source === 'pr-watch' ||
          String(row.requestId || '').startsWith('prwatch:'))
    );
    assert.equal(pausedWatchQueueRows.length, 0, '暂停期间手动检查仍向协调者派发了消息');
    const ghCallsAfterPausedCheck = readGhCalls(ghCallsFile).length;
    assert.equal(
      ghCallsAfterPausedCheck,
      ghCallsBeforeToggle + 1,
      '暂停期间手动检查未真实调用一次 gh pr view'
    );

    const resumeResponse = await clickPrWatchToggle(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      /恢复中…/,
      '恢复看护'
    );
    assertResponseStatus(resumeResponse, 'UI 恢复 PR 看护', 200);
    const resumePayload = await resumeResponse.json();
    assert.equal(resumePayload.watch?.id, watchId);
    assert.equal(resumePayload.watch?.enabled, true);
    await waitForText(watchPanel.getByTestId('pr-watch-toggle'), /暂停看护/, '恢复后暂停看护按钮');
    const resumedCard = watchPanel.getByTestId('pr-watch-card');
    assert.equal(await resumedCard.getAttribute('data-enabled'), 'true');
    assert.match((await resumedCard.textContent()) || '', /看护中/);
    await waitForText(watchPanel.getByTestId('pr-watch-notice'), /已恢复 PR 看护/, '恢复看护提示');
    const persistedResumedWatch = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}`
      ),
      '读取恢复后的 PR 看护',
      200
    );
    assert.equal(persistedResumedWatch.watch?.enabled, true);
    assert.equal(readGhCalls(ghCallsFile).length, ghCallsAfterPausedCheck, '恢复看护不应调用 gh');

    globalThis.console.log('10/11 刷新状态不调用 gh，并验证 390px 看护卡片与操作区');
    const ghCallsBeforeRefresh = readGhCalls(ghCallsFile).length;
    const desktopRefreshResponse = await clickPrWatchRefresh(
      page,
      bridge.baseUrl,
      watchPanel,
      watchId,
      '桌面'
    );
    assertResponseStatus(desktopRefreshResponse, '桌面刷新 PR 看护', 200);
    const desktopRefreshPayload = await desktopRefreshResponse.json();
    assert.equal(desktopRefreshPayload.watch?.id, watchId);
    assert.equal(desktopRefreshPayload.watch?.enabled, true);
    await waitForText(
      watchPanel.getByTestId('pr-watch-notice'),
      /已更新 PR 看护状态/,
      '桌面刷新提示'
    );
    await waitForVisibleText(watchPanel.getByTestId('pr-watch-card'), '刷新后的看护卡片');
    assert.equal(
      readGhCalls(ghCallsFile).length,
      ghCallsBeforeRefresh,
      '桌面刷新看护状态不应调用 gh'
    );
    const watchRunningShot = path.join(artifactsDir, 'pr-watch-running-1440.png');
    await page.screenshot({ path: watchRunningShot, fullPage: true });
    screenshotPaths.push(watchRunningShot);

    const mobileWatchView = await openMobileChanges(page);
    const mobileWatchSlot = mobileWatchView.slot;
    const mobileWatchChanges = mobileWatchView.changes;
    await assertNoHorizontalOverflow(page, '390px PR 看护 Changes', 390);
    const mobileWatchPanel = mobileWatchChanges.getByTestId('pr-watch-panel');
    await waitForVisibleText(mobileWatchPanel, '390px PR 看护面板');
    const mobileWatchCard = mobileWatchPanel.getByTestId('pr-watch-card');
    await waitForVisibleText(mobileWatchCard, '390px PR 看护卡片');
    await assertWithinViewportWidth(mobileWatchCard, '390px pr-watch-card', 390);
    await assertNoHorizontalOverflow(page, '390px PR 看护卡片滚动后', 390);
    const mobilePanelOverflow = await mobileWatchPanel.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth
    }));
    assert.ok(
      mobilePanelOverflow.scrollWidth <= mobilePanelOverflow.clientWidth + 1,
      `390px PR 看护面板内部横向溢出：${JSON.stringify(mobilePanelOverflow)}`
    );
    const mobileCardOverflow = await mobileWatchCard.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth
      };
    });
    assert.ok(
      mobileCardOverflow.left >= -1 && mobileCardOverflow.right <= 391,
      `390px pr-watch-card 超出视口：${JSON.stringify(mobileCardOverflow)}`
    );
    assert.ok(
      mobileCardOverflow.scrollWidth <= mobileCardOverflow.clientWidth + 1,
      `390px pr-watch-card 内部横向溢出：${JSON.stringify(mobileCardOverflow)}`
    );
    for (const [testId, label] of [
      ['pr-watch-check', '立即检查'],
      ['pr-watch-toggle', '暂停看护'],
      ['pr-watch-refresh', '刷新状态'],
      ['pr-watch-delete', '停止看护']
    ]) {
      const button = mobileWatchPanel.getByTestId(testId);
      await waitForVisibleText(button, `390px ${label} 按钮`);
      assert.equal(await button.isEnabled(), true, `390px ${label} 按钮不可点击`);
      await assertWithinViewportWidth(button, `390px ${testId}`, 390);
    }
    const ghCallsBeforeMobileRefresh = readGhCalls(ghCallsFile).length;
    const mobileRefreshResponse = await clickPrWatchRefresh(
      page,
      bridge.baseUrl,
      mobileWatchPanel,
      watchId,
      '390px'
    );
    assertResponseStatus(mobileRefreshResponse, '390px 刷新 PR 看护', 200);
    await waitForText(
      mobileWatchPanel.getByTestId('pr-watch-notice'),
      /已更新 PR 看护状态/,
      '390px 刷新提示'
    );
    await waitForVisibleText(mobileWatchPanel.getByTestId('pr-watch-card'), '390px 刷新后看护卡片');
    assert.equal(
      readGhCalls(ghCallsFile).length,
      ghCallsBeforeMobileRefresh,
      '390px 刷新看护状态不应调用 gh'
    );
    const watchCardMobileShot = path.join(artifactsDir, 'pr-watch-card-390.png');
    await page.screenshot({ path: watchCardMobileShot, fullPage: true });
    screenshotPaths.push(watchCardMobileShot);
    await closeMobileInspector(page, mobileWatchSlot);
    await switchToDesktop(page);
    ({ changes } = await openDesktopChanges(page));
    watchPanel = changes.getByTestId('pr-watch-panel');
    await waitForVisibleText(watchPanel.getByTestId('pr-watch-card'), '切回桌面看护卡片');
    assert.equal(
      readGhCalls(ghCallsFile).length,
      ghCallsBeforeRefresh,
      '刷新与 390px 查看流程不应新增 gh 调用'
    );

    globalThis.console.log('11/11 PR 看护删除：取消不发请求、确认处理中防重、最终刷新与请求计数');
    const deleteWatchButton = watchPanel.getByTestId('pr-watch-delete');
    await deleteWatchButton.click();
    const deleteConfirmation = watchPanel.getByTestId('pr-watch-delete-confirmation');
    await waitForVisibleText(deleteConfirmation, 'PR 看护删除确认区');
    assert.equal(await deleteWatchButton.getAttribute('aria-expanded'), 'true');
    assert.equal(
      countRequests(observedRequests, 'DELETE', `/pr-watches/${watchId}`),
      0,
      '打开删除确认区时不应发 DELETE'
    );
    await deleteConfirmation.getByTestId('pr-watch-delete-cancel').click();
    await deleteConfirmation.waitFor({ state: 'hidden', timeout: 5000 });
    await waitForVisibleText(watchPanel.getByTestId('pr-watch-card'), '取消删除后的看护卡片');
    assert.equal(
      countRequests(observedRequests, 'DELETE', `/pr-watches/${watchId}`),
      0,
      '取消删除确认后仍发出 DELETE 请求'
    );
    const stillPresentWatch = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}`
      ),
      '取消删除后读取 PR 看护',
      200
    );
    assert.equal(stillPresentWatch.watch?.id, watchId);
    assert.equal(
      readGhCalls(ghCallsFile).length,
      ghCallsBeforeRefresh,
      '取消删除 PR 看护不应调用 gh'
    );

    await deleteWatchButton.click();
    await waitForVisibleText(
      watchPanel.getByTestId('pr-watch-delete-confirmation'),
      '再次打开的 PR 看护删除确认区'
    );
    const deleteResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'DELETE',
      `/pr-watches/${watchId}`,
      20_000
    );
    const deleteResponse = await holdBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      `/pr-watches/${watchId}`,
      '确认删除 PR 看护',
      async () => {
        await watchPanel.getByTestId('pr-watch-delete-confirm').click();
        return deleteResponsePromise;
      },
      async () => {
        const confirming = watchPanel.getByTestId('pr-watch-delete-confirm');
        await waitForText(confirming, /停止中…/, '删除 PR 看护处理中态');
        assert.equal(await confirming.isDisabled(), true, '删除处理中确认按钮未禁用');
        assert.equal(await confirming.getAttribute('aria-busy'), 'true');
        assert.equal(
          await watchPanel.getByTestId('pr-watch-delete-cancel').isDisabled(),
          true,
          '删除处理中取消按钮未禁用'
        );
        for (const testId of ['pr-watch-check', 'pr-watch-toggle', 'pr-watch-refresh']) {
          assert.equal(
            await watchPanel.getByTestId(testId).isDisabled(),
            true,
            `删除处理中 ${testId} 未禁用`
          );
        }
        await confirming.evaluate((button) => {
          button.dispatchEvent(
            new globalThis.MouseEvent('click', { bubbles: true, cancelable: true })
          );
        });
      }
    );
    assertResponseStatus(deleteResponse, 'UI 确认删除 PR 看护', 200);
    const deletePayload = await deleteResponse.json();
    assert.equal(deletePayload.ok, true);
    assert.equal(deletePayload.removed, true);
    const restartedWatchButton = watchPanel.getByTestId('pr-watch-start');
    await waitForVisibleText(restartedWatchButton, '删除后重新出现的开启看护按钮');
    assert.equal(
      await watchPanel.getByTestId('pr-watch-card').count(),
      0,
      '删除成功后看护卡片仍存在'
    );
    assert.equal(
      await watchPanel.getByTestId('pr-watch-delete-confirmation').count(),
      0,
      '删除成功后确认区仍存在'
    );
    await waitForText(
      watchPanel.getByTestId('pr-watch-notice'),
      /已停止 PR 看护/,
      '删除看护成功提示'
    );
    const emptyWatchList = await assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches?runId=${encodeURIComponent(orchestrationRunId)}`
      ),
      '读取删除后的 PR 看护列表',
      200
    );
    assert.equal(emptyWatchList.watches?.length, 0, '删除后 PR 看护列表不为空');
    const deletedWatchLookup = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/pr-watches/${encodeURIComponent(watchId)}`
    );
    assert.equal(deletedWatchLookup.status, 404, '删除后读取单个 watch 未返回 404');
    assert.equal(deletedWatchLookup.payload?.code, 'not_found');
    assert.equal(
      fs.statSync(prWatchStateFile).mode & 0o777,
      0o600,
      '删除后 pr-watches.json 文件权限不是 0600'
    );
    const deletedStateOnDisk = JSON.parse(fs.readFileSync(prWatchStateFile, 'utf8'));
    assert.equal(deletedStateOnDisk.watches?.length, 0, '删除未持久化到 pr-watches.json');
    assert.equal(
      countRequests(observedRequests, 'DELETE', `/pr-watches/${watchId}`),
      1,
      '删除 PR 看护请求次数不是 1（可能重复删除）'
    );
    assert.equal(
      countResponses(observedResponses, 'DELETE', `/pr-watches/${watchId}`, 200),
      1,
      '删除 PR 看护 200 响应次数不是 1'
    );
    assert.equal(readGhCalls(ghCallsFile).length, ghCallsBeforeRefresh, '删除 PR 看护不应调用 gh');

    const watchListResponsesBeforeReload = countResponses(
      observedResponses,
      'GET',
      '/pr-watches',
      200
    );
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '最终刷新后的工作区壳层');
    await waitForSelectedRun(page, orchestrationRunId);
    ({ changes } = await openDesktopChanges(page));
    const finalWatchListResponses = await waitForObservedResponses(
      observedResponses,
      'GET',
      '/pr-watches',
      200,
      watchListResponsesBeforeReload + 1,
      '最终刷新后的 PR 看护列表'
    );
    assert.equal(
      new URLSearchParams(finalWatchListResponses.at(-1).search).get('runId'),
      orchestrationRunId,
      '最终刷新后的 PR 看护 GET 未绑定当前 runId'
    );
    const reloadedPrLink = changes.getByTestId('code-run-pr-link');
    await waitForVisibleText(reloadedPrLink, '刷新后的 PR 链接');
    assert.equal(await reloadedPrLink.getAttribute('href'), EXPECTED_PR_URL);
    assert.equal(await changes.getByTestId('code-run-open-pr').count(), 0);
    assert.equal(await changes.getByTestId('code-run-push').count(), 0);
    assert.equal(await changes.getByTestId('code-run-commit').count(), 0);
    await waitForText(changes.getByTestId('code-run-status'), /PR 已创建/, '刷新后的 PR 成功状态');
    assert.match((await changes.getByTestId('code-run-status').textContent()) || '', /PR 已创建/);
    const reloadedWatchPanel = changes.getByTestId('pr-watch-panel');
    await waitForVisibleText(reloadedWatchPanel, '最终刷新后的 PR 看护面板');
    await waitForVisibleText(
      reloadedWatchPanel.getByTestId('pr-watch-start'),
      '最终刷新后的开启 PR 看护按钮'
    );
    assert.equal(
      await reloadedWatchPanel.getByTestId('pr-watch-card').count(),
      0,
      '最终刷新后已删除的看护卡片重新出现'
    );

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
    const ghPrCreateCalls = ghCalls.filter(isGhPrCreateCall);
    const ghPrViewCalls = ghCalls.filter(isGhPrViewCall);
    assert.equal(
      ghCalls.length,
      6,
      `gh 调用次数应为 pr create 2 次 + pr view 4 次，实际 ${ghCalls.length} 次`
    );
    assert.equal(ghPrCreateCalls.length, 2, 'gh pr create 调用次数不是 2');
    for (const [index, call] of ghPrCreateCalls.entries()) {
      assertGhCallArgs(
        call,
        { title: prTitle, body: prBody, branch, base: prBase, draft: prDraft },
        index === 0 ? 'PR 失败调用' : 'PR 成功调用'
      );
    }
    assert.equal(ghPrViewCalls.length, 4, 'gh pr view 调用次数不是 4');
    for (const [index, call] of ghPrViewCalls.entries()) {
      assertGhViewCallArgs(call, `PR 看护检查 ${index + 1}`);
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
    assert.equal(
      countRequests(observedRequests, 'GET', '/pr-watches'),
      2,
      'PR 看护 GET /pr-watches 请求次数应为初始加载 + 最终刷新共 2 次'
    );
    assert.equal(
      countResponses(observedResponses, 'GET', '/pr-watches', 200),
      2,
      'PR 看护 GET /pr-watches 200 响应次数不是 2'
    );
    assert.equal(
      countRequests(observedRequests, 'POST', '/pr-watches'),
      1,
      '开启 PR 看护 POST /pr-watches 请求次数不是 1'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', '/pr-watches', 201),
      1,
      '开启 PR 看护 201 响应次数不是 1'
    );
    assert.equal(
      countRequests(observedRequests, 'POST', `/pr-watches/${watchId}/check`),
      4,
      'PR 看护立即检查请求次数不是 4'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', `/pr-watches/${watchId}/check`, 200),
      4,
      'PR 看护立即检查 200 响应次数不是 4'
    );
    assert.equal(
      countRequests(observedRequests, 'POST', `/pr-watches/${watchId}/toggle`),
      2,
      'PR 看护暂停/恢复请求次数不是 2'
    );
    assert.equal(
      countResponses(observedResponses, 'POST', `/pr-watches/${watchId}/toggle`, 200),
      2,
      'PR 看护暂停/恢复 200 响应次数不是 2'
    );
    assert.equal(
      countRequests(observedRequests, 'GET', `/pr-watches/${watchId}`),
      2,
      'PR 看护桌面/390px 刷新 GET 请求次数不是 2'
    );
    assert.equal(
      countResponses(observedResponses, 'GET', `/pr-watches/${watchId}`, 200),
      2,
      'PR 看护桌面/390px 刷新 200 响应次数不是 2'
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

    globalThis.console.log(
      '审阅闭环真实 E2E 通过：提交 / Push / 创建 PR / 错误重试 / PR 看护 / 390px'
    );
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
      '  - PR 看护：开启/失败检查/脱敏错误/恢复/暂停恢复/刷新/删除；评论正文与假密钥未保存或泄露，board Run 不唤醒'
    );
    globalThis.console.log(
      `  - gh 调用：pr create ${ghPrCreateCalls.length} 次（失败 + 成功），pr view ${ghPrViewCalls.length} 次；参数与预期字段一致，刷新/删除未增加调用`
    );
    globalThis.console.log(
      '  - 390px：Changes、提交/创建 PR 弹窗、错误/成功态、PR 链接与 PR 看护卡片均无页面横向溢出，长标题内部滚动'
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
    if (observedResponses.length) {
      globalThis.console.error(
        `bridge 响应观察（最近 30 条）：${JSON.stringify(observedResponses.slice(-30))}`
      );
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
