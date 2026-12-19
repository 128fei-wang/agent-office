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
  runBuild,
  runChecked,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  waitForBridgeResponse,
  waitForVisibleText
} from './real-bridge-harness.mjs';

const EXPECTED_409_CONSOLE = /Failed to load resource: the server responded with a status of 409/;

function writePrivateFile(file, content) {
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function assertBridgeOk(result, label, expectedStatus = null) {
  assert.ok(result.status >= 200 && result.status < 300, bridgeFailure(label, result));
  if (expectedStatus !== null) {
    assert.equal(result.status, expectedStatus, bridgeFailure(label, result));
  }
  return result.payload;
}

function assertResponseOk(response, label, expected = null) {
  assert.ok(
    response.status() >= 200 && response.status() < 300,
    `${label} 失败：HTTP ${response.status()}`
  );
  if (expected !== null) {
    assert.equal(response.status(), expected, `${label} 期望 HTTP ${expected}`);
  }
}

function pathMatches(pathname, matcher) {
  if (typeof matcher === 'string') return pathname === matcher;
  matcher.lastIndex = 0;
  return matcher.test(pathname);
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
  // Only intercept requests for the target path. Routing every request caused a
  // race with page.unroute() when the UI issued its follow-up list refresh
  // immediately after the held mutation completed.
  const urlMatcher = (url) => {
    try {
      return url.origin === bridgeBase && pathMatches(url.pathname, matcher);
    } catch {
      return false;
    }
  };
  const handler = async (route) => {
    const request = route.request();
    if (!intercepted && request.method() === method) {
      intercepted = true;
      notifyHit();
      await gate;
    }
    await route.continue();
  };

  await page.route(urlMatcher, handler);
  try {
    actionPromise = Promise.resolve().then(action);
    const first = await Promise.race([hit.then(() => 'hit'), actionPromise.then(() => 'done')]);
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
    // Give follow-up UI requests (e.g. the list refresh issued in the same
    // tick as the held response) a moment to pass through before removing the
    // route; unroute() during that window can drop the follow-up fetch.
    await delay(80);
    await page.unroute(urlMatcher, handler).catch(() => undefined);
  }
}

async function triggerBridgeRequest(
  page,
  bridgeBase,
  method,
  pathname,
  label,
  trigger,
  onPending = null,
  timeout = 30_000
) {
  const responsePromise = waitForBridgeResponse(page, bridgeBase, method, pathname, timeout);
  return holdBridgeRequest(
    page,
    bridgeBase,
    method,
    pathname,
    label,
    async () => {
      await trigger();
      return responsePromise;
    },
    onPending
  );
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

function countRequests(observedRequests, method, pathname) {
  return observedRequests.filter(
    (entry) =>
      entry.method === method &&
      (typeof pathname === 'string'
        ? entry.pathname === pathname
        : pathMatches(entry.pathname, pathname))
  ).length;
}

function matchingRequests(observedRequests, method, pathname) {
  return observedRequests.filter(
    (entry) =>
      entry.method === method &&
      (typeof pathname === 'string'
        ? entry.pathname === pathname
        : pathMatches(entry.pathname, pathname))
  );
}

async function dispatchDuplicateClick(page, testId) {
  await page.getByTestId(testId).evaluate((node) => {
    node.dispatchEvent(new globalThis.MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function waitForButtonBusy(page, testId, busyText, label) {
  try {
    await page.waitForFunction(
      ({ expectedTestId, expectedText }) => {
        const node = globalThis.document.querySelector(`[data-testid="${expectedTestId}"]`);
        if (!node) return false;
        const text = node.textContent || '';
        return (
          text.includes(expectedText) &&
          node.disabled === true &&
          node.getAttribute('aria-busy') === 'true'
        );
      },
      { expectedTestId: testId, expectedText: busyText },
      { timeout: 5000 }
    );
  } catch (error) {
    throw new Error(
      `${label} 未进入处理中态：${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function consumeExpectedHttpFailure({
  consoleErrors,
  httpErrors,
  consoleStart,
  httpStart,
  expectedStatus,
  method,
  pathname,
  label
}) {
  const deadline = Date.now() + 2500;
  while (
    (consoleErrors.length <= consoleStart || httpErrors.length <= httpStart) &&
    Date.now() < deadline
  ) {
    await delay(50);
  }
  const consoleWindow = consoleErrors.splice(consoleStart);
  const httpWindow = httpErrors.splice(httpStart);
  const expectedConsole = consoleWindow.filter((entry) =>
    expectedStatus === 409
      ? EXPECTED_409_CONSOLE.test(entry.text)
      : entry.text.includes(`status of ${expectedStatus}`)
  );
  const unexpectedConsole = consoleWindow.filter((entry) => !expectedConsole.includes(entry));
  consoleErrors.push(...unexpectedConsole);
  assert.equal(
    expectedConsole.length,
    1,
    `${label} 应仅产生一条预期 HTTP ${expectedStatus} 控制台网络错误，实际：${JSON.stringify(
      consoleWindow
    )}`
  );

  const expectedHttp = httpWindow.filter(
    (entry) =>
      entry.status === expectedStatus && entry.method === method && entry.pathname === pathname
  );
  const unexpectedHttp = httpWindow.filter((entry) => !expectedHttp.includes(entry));
  httpErrors.push(...unexpectedHttp);
  assert.equal(
    expectedHttp.length,
    1,
    `${label} 应仅产生一条预期 ${expectedStatus} ${method} ${pathname} 响应，实际：${JSON.stringify(
      httpWindow
    )}`
  );
}

function pageWidthMetrics(page) {
  return page.evaluate(() => ({
    innerWidth: globalThis.window.innerWidth,
    documentScrollWidth: globalThis.document.documentElement.scrollWidth,
    bodyScrollWidth: globalThis.document.body.scrollWidth
  }));
}

async function assertNoHorizontalOverflow(page, label, expectedWidth = null) {
  const metrics = await pageWidthMetrics(page);
  if (expectedWidth !== null) {
    assert.equal(metrics.innerWidth, expectedWidth, `${label} 视口宽度异常`);
  }
  assert.ok(
    metrics.documentScrollWidth <= metrics.innerWidth + 1,
    `${label} 页面横向溢出：documentElement.scrollWidth=${metrics.documentScrollWidth}, innerWidth=${metrics.innerWidth}`
  );
  assert.ok(
    metrics.bodyScrollWidth <= metrics.innerWidth + 1,
    `${label} 页面横向溢出：body.scrollWidth=${metrics.bodyScrollWidth}, innerWidth=${metrics.innerWidth}`
  );
  return metrics;
}

async function assertLocatorWithinViewport(locator, label, width, height = null) {
  await locator.scrollIntoViewIfNeeded().catch(() => undefined);
  const box = await locator.boundingBox();
  assert.ok(box, `${label} 缺少可测量边界框`);
  assert.ok(box.x >= -1, `${label} 左侧越界：${JSON.stringify(box)}`);
  assert.ok(box.x + box.width <= width + 1, `${label} 右侧越界：${JSON.stringify(box)}`);
  if (height !== null) {
    assert.ok(box.y >= -1, `${label} 顶部越界：${JSON.stringify(box)}`);
    assert.ok(box.y + box.height <= height + 1, `${label} 底部越界：${JSON.stringify(box)}`);
  }
  return box;
}

async function assertLocatorHasNoHorizontalOverflow(locator, label) {
  const metrics = await locator.evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label} 横向溢出：scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`
  );
  return metrics;
}

async function waitForAnimationFrames(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        globalThis.requestAnimationFrame(() => {
          globalThis.requestAnimationFrame(() => resolve(undefined));
        });
      })
  );
}

function git(repoDir, args, env) {
  return runChecked('git', ['-C', repoDir, ...args], { env });
}

function makeSeededRepo(repoDir, fileName, content, branch, env) {
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, fileName), content, 'utf8');
  git(repoDir, ['init', '-q'], env);
  git(repoDir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], env);
  git(repoDir, ['config', 'user.name', 'Agent Office Multi Repo E2E'], env);
  git(repoDir, ['config', 'user.email', 'multi-repo-e2e@example.test'], env);
  git(repoDir, ['add', '-A'], env);
  git(repoDir, ['commit', '-qm', 'base'], env);
}

function normalizeExistingPath(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

function gitWorktrees(repoDir, env) {
  const output = git(repoDir, ['worktree', 'list', '--porcelain'], env);
  const rows = [];
  let current = null;
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) {
      if (current) rows.push(current);
      current = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      if (current) rows.push(current);
      current = { path: line.slice('worktree '.length), branch: '', head: '' };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length);
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length);
    }
  }
  if (current) rows.push(current);
  return rows;
}

function assertWorktreeLinked(repoDir, worktreePath, branch, env, label) {
  const expectedPath = normalizeExistingPath(worktreePath);
  const match = gitWorktrees(repoDir, env).find(
    (row) => normalizeExistingPath(row.path) === expectedPath
  );
  assert.ok(
    match,
    `${label} 的 worktree list 未包含 ${worktreePath}：\n${git(
      repoDir,
      ['worktree', 'list', '--porcelain'],
      env
    )}`
  );
  assert.equal(match.branch, `refs/heads/${branch}`, `${label} worktree 分支不一致`);
  return match;
}

function assertWorktreeAbsent(repoDir, worktreePath, env, label) {
  const expectedPath = normalizeExistingPath(worktreePath);
  const match = gitWorktrees(repoDir, env).find(
    (row) => normalizeExistingPath(row.path) === expectedPath
  );
  assert.equal(match, undefined, `${label} 释放后 worktree list 仍包含 ${worktreePath}`);
}

function assertPathAbsent(target, label) {
  let exists = true;
  try {
    fs.lstatSync(target);
  } catch (error) {
    if (error && error.code === 'ENOENT') exists = false;
    else throw error;
  }
  assert.equal(exists, false, `${label} 仍存在：${target}`);
}

function assertGitClean(repoDir, env, label) {
  const status = git(repoDir, ['status', '--porcelain'], env);
  assert.equal(status.trim(), '', `${label} 工作区不干净：${status}`);
}

async function waitForProjectEmpty(page) {
  await waitForVisibleText(page.getByTestId('multi-repo-projects-empty'), '多仓项目空态');
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 多仓 Task Folder E2E：未找到可执行的 Chromium/chrome-headless-shell。请设置 CHROME_BIN 或安装浏览器。'
    );
    return;
  }
  globalThis.console.log(`真实 bridge 多仓 Task Folder E2E 使用浏览器：${chrome}`);

  runBuild();

  const runTag = `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
  const tempRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-multirepo-'))
  );
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const projectsRoot = path.join(tempRoot, 'projects-root');
  const repoA = path.join(projectsRoot, 'repo-a');
  const repoB = path.join(projectsRoot, 'repo-b');
  const docsShared = path.join(projectsRoot, 'docs-shared');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'ao-real-bridge-multirepo-shots-'))
  );

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  writePrivateFile(providersFile, '{}\n');
  assert.equal(fs.statSync(providersFile).mode & 0o777, 0o600, '空 providers 文件权限不是 0600');

  const sessionToken = randomBytes(32).toString('hex');
  writePrivateFile(path.join(stateDir, 'browser-session.token'), `${sessionToken}\n`);

  const baseEnv = isolatedEnv(tempRoot, binDir);
  const gitEnv = {
    ...baseEnv,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0'
  };

  fs.mkdirSync(projectsRoot, { recursive: true });
  makeSeededRepo(repoA, 'a.txt', 'initial repo-a\n', 'main', gitEnv);
  makeSeededRepo(repoB, 'b.txt', 'initial repo-b\n', 'develop', gitEnv);
  fs.mkdirSync(docsShared, { recursive: true });
  fs.writeFileSync(path.join(docsShared, 'shared.txt'), 'shared docs content\n', 'utf8');
  fs.mkdirSync(path.join(projectsRoot, '.hidden-dir'), { recursive: true });
  fs.writeFileSync(path.join(projectsRoot, '.hidden-dir', 'secret.txt'), 'ignore me\n', 'utf8');
  fs.mkdirSync(path.join(projectsRoot, 'node_modules', 'fixture-package'), { recursive: true });
  fs.writeFileSync(
    path.join(projectsRoot, 'node_modules', 'fixture-package', 'index.js'),
    'module.exports = {};\n',
    'utf8'
  );
  fs.writeFileSync(path.join(projectsRoot, 'ignored-file.txt'), 'ignore me too\n', 'utf8');

  assert.equal(fs.existsSync(path.join(tempRoot, 'home')), true, '临时 HOME 未创建');
  assert.equal(
    git(repoA, ['symbolic-ref', '--short', 'HEAD'], gitEnv).trim(),
    'main',
    'repo-a 基线分支异常'
  );
  assert.equal(
    git(repoB, ['symbolic-ref', '--short', 'HEAD'], gitEnv).trim(),
    'develop',
    'repo-b 基线分支异常'
  );

  const [bridgePort, servePort] = await Promise.all([findFreePort(), findServeOriginPort()]);
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const serverUrl = `http://127.0.0.1:${servePort}/workspace/`;
  const bridgeEnv = {
    ...baseEnv,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AGENT_OFFICE_SESSION_HOST_DIR: path.join(stateDir, 'session-host'),
    AGENT_OFFICE_SESSION_HOST_NO_AUTOSTART: '1'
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
  const projectName = '多仓 E2E';
  const branch = `feature/multi-e2e-${runTag}`;
  const commitMessage = `多仓真实提交 ${runTag}`;

  globalThis.console.log(`多仓 E2E 截图目录：${artifactsDir}`);

  try {
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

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
      consoleErrors.push({ text, url });
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      const url = response.url();
      if (/favicon\.ico/i.test(url)) return;
      let pathname = '';
      try {
        pathname = new URL(url).pathname;
      } catch {
        pathname = '';
      }
      httpErrors.push({
        status: response.status(),
        method: response.request().method(),
        pathname,
        url
      });
    });
    observeBridgeRequests(page, bridge.baseUrl, observedRequests);

    globalThis.console.log('1/7 打开工作台、扫描父目录并创建多仓项目');
    await page.goto(`${serverUrl}?legacy=1`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    const injection = await page.evaluate(() => ({
      token: globalThis.window.AGENT_OFFICE_SESSION || '',
      bridgeUrl: globalThis.localStorage.getItem('agent-office.bridge-url') || ''
    }));
    assert.equal(injection.token, sessionToken, 'serve.py 未注入临时 session token');
    assert.equal(injection.bridgeUrl, bridge.baseUrl, 'serve.py 未注入临时 bridge URL');
    await assertNoHorizontalOverflow(page, '1440px 初始页面', 1440);

    const header = page.getByTestId('workspace-header');
    await waitForVisibleText(header, '工作台顶栏');
    await header.getByRole('button', { name: '更多操作', exact: true }).click();
    const moreMenu = page.getByRole('menu', { name: '更多操作' });
    await waitForVisibleText(moreMenu, '更多操作菜单');
    const openMultiRepo = page.getByTestId('open-multi-repo');
    await waitForVisibleText(openMultiRepo, '多仓 Task Folder 入口');
    assert.equal(await openMultiRepo.getAttribute('role'), 'menuitem', '多仓入口不是 menuitem');
    assert.equal(
      await openMultiRepo.getAttribute('aria-label'),
      '多仓 Task Folder…',
      '多仓入口可访问名称异常'
    );
    assert.match((await openMultiRepo.textContent()) || '', /多仓 Task Folder…/);

    const openProjectsResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'GET',
      '/multi-repo/projects',
      '打开多仓 Task Folder 面板',
      () => openMultiRepo.click(),
      async () => {
        const modal = page.getByTestId('multi-repo-modal');
        await waitForVisibleText(modal, '多仓 Task Folder 弹窗');
        assert.equal(
          await modal.getAttribute('aria-busy'),
          'true',
          '首次加载多仓项目时弹窗未标记 aria-busy'
        );
        await waitForVisibleText(
          modal.getByTestId('multi-repo-projects-loading'),
          '多仓项目加载态'
        );
      }
    );
    assertResponseOk(openProjectsResponse, '首次加载多仓项目', 200);
    assert.deepEqual(
      (await openProjectsResponse.json()).projects,
      [],
      '初始多仓项目列表不是空数组'
    );

    const modal = page.getByTestId('multi-repo-modal');
    await waitForProjectEmpty(page);
    const rootInput = modal.getByTestId('multi-repo-root-input');
    const scanButton = modal.getByTestId('multi-repo-scan');
    await rootInput.fill(projectsRoot);
    assert.equal(await scanButton.isEnabled(), true, '扫描按钮初始不可用');
    assert.equal(
      await modal.getByTestId('multi-repo-member-option').count(),
      0,
      '扫描前已出现成员'
    );

    const scanCountBefore = countRequests(observedRequests, 'POST', '/multi-repo/scan');
    const scanResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      '/multi-repo/scan',
      '扫描多仓父目录',
      () => scanButton.click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-scan', '扫描中…', '扫描多仓父目录');
        assert.equal(await rootInput.isDisabled(), true, '扫描处理中根目录输入框未禁用');
        assert.equal(
          await modal.getAttribute('aria-busy'),
          'true',
          '扫描处理中多仓弹窗未标记 aria-busy'
        );
        await dispatchDuplicateClick(page, 'multi-repo-scan');
      }
    );
    assertResponseOk(scanResponse, '扫描多仓父目录', 200);
    const scanPayload = await scanResponse.json();
    assert.equal(scanPayload.root, projectsRoot, '扫描返回的父目录不是临时 projectsRoot');
    assert.deepEqual(
      scanPayload.members.map((member) => member.name),
      ['docs-shared', 'repo-a', 'repo-b'],
      '扫描结果未精确排除隐藏目录、node_modules 或普通文件'
    );
    assert.equal(
      countRequests(observedRequests, 'POST', '/multi-repo/scan'),
      scanCountBefore + 1,
      '扫描处理中重复点击产生了多次请求'
    );

    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="multi-repo-member-option"]').length ===
        3,
      null,
      { timeout: 10_000 }
    );
    const memberOption = (name) =>
      modal.locator(`[data-testid="multi-repo-member-option"][data-member-name="${name}"]`);
    const scanStatus = modal.getByTestId('multi-repo-scan-status');
    assert.equal(await scanStatus.getAttribute('role'), 'status', '扫描结果状态缺少 role=status');
    assert.match((await scanStatus.textContent()) || '', /发现 3 个直接子目录成员/);
    assert.equal(await modal.getByTestId('multi-repo-member-option').count(), 3);
    assert.doesNotMatch(
      (await modal.locator('.ao-multi-member-options').textContent()) || '',
      /hidden-dir|node_modules|ignored-file/
    );

    for (const name of ['repo-a', 'repo-b']) {
      const option = memberOption(name);
      assert.match((await option.textContent()) || '', /Git/);
      assert.equal(
        await option.getByRole('checkbox', { name: `选择成员 ${name}` }).isChecked(),
        true,
        `${name} 默认未勾选`
      );
    }
    assert.match((await memberOption('docs-shared').textContent()) || '', /目录/);
    assert.equal(
      await memberOption('docs-shared')
        .getByRole('checkbox', { name: '选择成员 docs-shared' })
        .isChecked(),
      false,
      '非 Git 成员 docs-shared 默认勾选状态异常'
    );
    assert.equal(
      await modal.getByTestId('multi-repo-base-branch-repo-a').inputValue(),
      'main',
      'repo-a 扫描基线分支异常'
    );
    assert.equal(
      await modal.getByTestId('multi-repo-base-branch-repo-b').inputValue(),
      'develop',
      'repo-b 扫描基线分支异常'
    );
    assert.equal(
      await modal.getByTestId('multi-repo-base-branch-docs-shared').count(),
      0,
      '目录成员不应显示基线分支输入框'
    );

    const repoBCheckbox = memberOption('repo-b').getByRole('checkbox', {
      name: '选择成员 repo-b'
    });
    await repoBCheckbox.uncheck();
    assert.equal(await repoBCheckbox.isChecked(), false, 'repo-b 取消勾选失败');
    await repoBCheckbox.check();
    await memberOption('docs-shared')
      .getByRole('checkbox', { name: '选择成员 docs-shared' })
      .check();
    await modal.getByTestId('multi-repo-project-name').fill(projectName);

    const createProjectCountBefore = countRequests(
      observedRequests,
      'POST',
      '/multi-repo/projects'
    );
    const createProjectResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      '/multi-repo/projects',
      '创建多仓项目',
      () => modal.getByTestId('multi-repo-create-project').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-create-project', '创建中…', '创建多仓项目');
        assert.equal(
          await modal.getByTestId('multi-repo-project-name').isDisabled(),
          true,
          '创建项目处理中项目名输入框未禁用'
        );
        assert.equal(await modal.getByTestId('multi-repo-create-project').isDisabled(), true);
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-create-project');
      }
    );
    assertResponseOk(createProjectResponse, '创建多仓项目', 201);
    const createProjectPayload = await createProjectResponse.json();
    const createdProject = createProjectPayload.project;
    assert.match(createdProject.id, /^mp-[0-9a-f]{32}$/, '创建项目 id 格式异常');
    assert.equal(createdProject.name, projectName);
    assert.equal(createdProject.root, projectsRoot);
    assert.equal(createdProject.members.length, 3, '创建项目成员数不是 3');
    const projectMembersByName = Object.fromEntries(
      createdProject.members.map((member) => [member.name, member])
    );
    assert.equal(projectMembersByName['repo-a'].kind, 'git');
    assert.equal(projectMembersByName['repo-a'].baseBranch, 'main');
    assert.equal(projectMembersByName['repo-b'].kind, 'git');
    assert.equal(projectMembersByName['repo-b'].baseBranch, 'develop');
    assert.equal(projectMembersByName['docs-shared'].kind, 'dir');
    assert.equal(
      countRequests(observedRequests, 'POST', '/multi-repo/projects'),
      createProjectCountBefore + 1,
      '创建项目处理中重复点击产生了多次请求'
    );
    const createProjectRequest = matchingRequests(
      observedRequests,
      'POST',
      '/multi-repo/projects'
    ).at(-1);
    assert.equal(createProjectRequest.body.root, projectsRoot);
    assert.equal(createProjectRequest.body.name, projectName);
    assert.deepEqual(createProjectRequest.body.members.map((member) => member.name).sort(), [
      'docs-shared',
      'repo-a',
      'repo-b'
    ]);
    assert.deepEqual(
      createProjectRequest.body.members.find((member) => member.name === 'docs-shared'),
      { name: 'docs-shared', kind: 'dir' }
    );

    const projectSuccess = modal.getByTestId('multi-repo-project-success');
    await waitForVisibleText(projectSuccess, '创建多仓项目成功提示');
    assert.equal(await projectSuccess.getAttribute('role'), 'status');
    assert.match((await projectSuccess.textContent()) || '', /已创建多仓项目“多仓 E2E”/);
    const projectItem = modal.locator(
      `[data-testid="multi-repo-project-item"][data-project-id="${createdProject.id}"]`
    );
    await waitForVisibleText(projectItem, '新建多仓项目条目');
    assert.equal(await projectItem.getAttribute('aria-pressed'), 'true', '新项目未选中');
    assert.match((await projectItem.textContent()) || '', /多仓 E2E/);
    assert.match((await projectItem.textContent()) || '', /3 个成员/);
    assert.equal(await rootInput.inputValue(), '', '创建项目后扫描根目录未清空');
    await waitForVisibleText(
      modal.getByTestId('multi-repo-task-folders-empty'),
      '新项目 Task Folder 空态'
    );

    const listedProjects = assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/multi-repo/projects'),
      '读取多仓项目列表',
      200
    );
    const listedProject = listedProjects.projects.find((item) => item.id === createdProject.id);
    assert.ok(listedProject, 'GET /multi-repo/projects 未返回新建项目');
    assert.equal(listedProject.root, projectsRoot);
    assert.deepEqual(
      listedProject.members.map((member) => `${member.name}:${member.kind}`).sort(),
      ['docs-shared:dir', 'repo-a:git', 'repo-b:git']
    );

    globalThis.console.log(
      '2/7 创建 Task Folder 并核对真实 Git worktree、符号链接与 folder workspace'
    );
    const branchInput = modal.getByTestId('multi-repo-branch-input');
    const createFolderButton = modal.getByTestId('multi-repo-create-folder');
    await createFolderButton.click();
    const folderValidation = modal.getByTestId('multi-repo-folder-error');
    await waitForVisibleText(folderValidation, 'Task Folder 空分支校验');
    assert.equal(await folderValidation.getAttribute('role'), 'alert');
    assert.match((await folderValidation.textContent()) || '', /请输入分支名/);
    assert.equal(
      countRequests(observedRequests, 'POST', /^\/multi-repo\/projects\/[^/]+\/task-folders$/),
      0,
      '空分支校验仍发出了创建请求'
    );

    await branchInput.fill(branch);
    await folderValidation.waitFor({ state: 'hidden', timeout: 5000 });
    const createFolderPath = `/multi-repo/projects/${createdProject.id}/task-folders`;
    const createFolderCountBefore = countRequests(observedRequests, 'POST', createFolderPath);
    const createFolderResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      createFolderPath,
      '创建 Task Folder',
      () => createFolderButton.click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-create-folder', '创建中…', '创建 Task Folder');
        assert.equal(await branchInput.isDisabled(), true, '创建 Task Folder 时分支输入未禁用');
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-create-folder');
      }
    );
    assertResponseOk(createFolderResponse, '创建 Task Folder', 201);
    const createFolderPayload = await createFolderResponse.json();
    const createdFolder = createFolderPayload.taskFolder;
    const createdWorkspace = createFolderPayload.workspace;
    assert.match(createdFolder.id, /^tf-[0-9a-f]{32}$/, 'Task Folder id 格式异常');
    assert.equal(createdFolder.projectId, createdProject.id);
    assert.equal(createdFolder.branch, branch);
    assert.equal(createdFolder.status, 'active');
    assert.ok(createdFolder.path.startsWith(stateDir), 'Task Folder 路径未位于临时 state 下');
    assert.equal(createdWorkspace.id, createdFolder.workspaceId);
    assert.equal(createdWorkspace.name, `${projectName} · ${branch}`);
    assert.equal(createdWorkspace.path, createdFolder.path);
    assert.equal(createdWorkspace.projectMode, 'folder');
    assert.equal(createdWorkspace.worktreeRequired, false);
    assert.equal(
      countRequests(observedRequests, 'POST', createFolderPath),
      createFolderCountBefore + 1,
      '创建 Task Folder 处理中重复点击产生了多次请求'
    );
    assert.deepEqual(matchingRequests(observedRequests, 'POST', createFolderPath).at(-1).body, {
      branch
    });

    const folderSuccess = modal.getByTestId('multi-repo-folder-success');
    await waitForVisibleText(folderSuccess, 'Task Folder 创建成功提示');
    assert.equal(await folderSuccess.getAttribute('role'), 'status');
    assert.equal(await folderSuccess.getAttribute('data-branch'), branch);
    assert.equal(await folderSuccess.getAttribute('data-workspace-id'), createdWorkspace.id);
    const folderSuccessText = (await folderSuccess.textContent()) || '';
    assert.ok(folderSuccessText.includes(branch));
    assert.match(folderSuccessText, /文件夹项目/);
    assert.ok(folderSuccessText.includes(createdWorkspace.name));
    assert.equal(await branchInput.inputValue(), '', '创建 Task Folder 后分支输入框未清空');

    const folderItem = modal.locator(
      `[data-testid="multi-repo-task-folder-item"][data-folder-id="${createdFolder.id}"]`
    );
    await waitForVisibleText(folderItem, '新建 Task Folder 条目');
    assert.equal(await folderItem.getAttribute('aria-pressed'), 'true');
    assert.match((await folderItem.textContent()) || '', /使用中/);
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="multi-repo-inspect-member"]').length ===
        3,
      null,
      { timeout: 15_000 }
    );

    const folderListPayload = assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/multi-repo/projects/${encodeURIComponent(createdProject.id)}/task-folders`
      ),
      '读取 Task Folder 列表',
      200
    );
    assert.equal(folderListPayload.taskFolders.length, 1);
    assert.equal(folderListPayload.taskFolders[0].id, createdFolder.id);
    const detailPayload = assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/multi-repo/task-folders/${encodeURIComponent(createdFolder.id)}`
      ),
      '读取 Task Folder 详情',
      200
    );
    assert.equal(detailPayload.taskFolder.status, 'active');
    assert.equal(detailPayload.inspect.clean, true);
    assert.equal(detailPayload.inspect.members.length, 3);

    const folderRoot = normalizeExistingPath(createdFolder.path);
    assert.equal(folderRoot, createdFolder.path, 'Task Folder 路径不是规范化绝对路径');
    assert.equal(fs.statSync(folderRoot).mode & 0o777, 0o700, 'Task Folder 根目录权限不是 0700');
    const folderMemberByName = Object.fromEntries(
      createdFolder.members.map((member) => [member.name, member])
    );
    const worktreeA = path.join(folderRoot, 'repo-a');
    const worktreeB = path.join(folderRoot, 'repo-b');
    const sharedLink = path.join(folderRoot, 'docs-shared');
    assert.equal(folderMemberByName['repo-a'].path, worktreeA);
    assert.equal(folderMemberByName['repo-b'].path, worktreeB);
    assert.equal(folderMemberByName['docs-shared'].path, sharedLink);
    for (const [name, sourceRepo, worktree] of [
      ['repo-a', repoA, worktreeA],
      ['repo-b', repoB, worktreeB]
    ]) {
      assert.equal(folderMemberByName[name].kind, 'git');
      assert.equal(folderMemberByName[name].branch, branch);
      assert.equal(fs.statSync(worktree).isDirectory(), true, `${name} worktree 不是目录`);
      assert.equal(
        fs.lstatSync(worktree).isSymbolicLink(),
        false,
        `${name} worktree 不应是符号链接`
      );
      assert.equal(fs.existsSync(path.join(worktree, '.git')), true, `${name} worktree 缺少 .git`);
      assert.equal(
        git(worktree, ['symbolic-ref', '--short', 'HEAD'], gitEnv).trim(),
        branch,
        `${name} worktree 分支不是 ${branch}`
      );
      assertWorktreeLinked(sourceRepo, worktree, branch, gitEnv, name);
    }
    const sharedStat = fs.lstatSync(sharedLink);
    assert.equal(sharedStat.isSymbolicLink(), true, 'docs-shared 不是符号链接');
    assert.equal(
      normalizeExistingPath(sharedLink),
      normalizeExistingPath(docsShared),
      'docs-shared 符号链接目标不是源目录'
    );
    assert.equal(
      fs.readFileSync(path.join(sharedLink, 'shared.txt'), 'utf8'),
      'shared docs content\n',
      '通过符号链接读取 shared.txt 内容不一致'
    );

    const workspacesPayload = assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces'),
      '读取 Code Workspace 列表',
      200
    );
    const folderWorkspace = workspacesPayload.workspaces.find(
      (workspace) => workspace.id === createdWorkspace.id
    );
    assert.ok(folderWorkspace, 'GET /code/workspaces 未包含新 folder workspace');
    assert.equal(folderWorkspace.name, `${projectName} · ${branch}`);
    assert.equal(folderWorkspace.path, folderRoot);
    assert.equal(folderWorkspace.projectMode, 'folder');

    globalThis.console.log('3/7 inspect、批量提交并验证刷新后的真实 Git 与 UI 状态');
    fs.writeFileSync(path.join(worktreeA, 'a.txt'), 'repo-a changed\n', 'utf8');
    fs.writeFileSync(path.join(worktreeA, 'new-a.txt'), 'new repo-a file\n', 'utf8');
    fs.writeFileSync(path.join(worktreeB, 'b.txt'), 'repo-b changed\n', 'utf8');
    fs.writeFileSync(path.join(worktreeB, 'new-b.txt'), 'new repo-b file\n', 'utf8');

    const detailPath = `/multi-repo/task-folders/${encodeURIComponent(createdFolder.id)}`;
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="multi-repo-refresh"]');
        return Boolean(button && !button.disabled);
      },
      null,
      { timeout: 10_000 }
    );
    const dirtyRefreshResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'GET',
      detailPath,
      '刷新 Task Folder inspect',
      () => modal.getByTestId('multi-repo-refresh').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-refresh', '刷新中…', '刷新 Task Folder inspect');
      }
    );
    assertResponseOk(dirtyRefreshResponse, '刷新 Task Folder inspect', 200);
    const dirtyInspectPayload = await dirtyRefreshResponse.json();
    assert.equal(dirtyInspectPayload.inspect.clean, false);
    const dirtyInspectByName = Object.fromEntries(
      dirtyInspectPayload.inspect.members.map((member) => [member.name, member])
    );
    assert.equal(dirtyInspectByName['repo-a'].dirty, true);
    assert.equal(dirtyInspectByName['repo-b'].dirty, true);
    assert.ok(dirtyInspectByName['repo-a'].dirtyFiles.includes('a.txt'));
    assert.ok(dirtyInspectByName['repo-a'].dirtyFiles.includes('new-a.txt'));
    assert.ok(dirtyInspectByName['repo-b'].dirtyFiles.includes('b.txt'));
    assert.ok(dirtyInspectByName['repo-b'].dirtyFiles.includes('new-b.txt'));

    const inspectLocator = modal.getByTestId('multi-repo-inspect');
    const inspectSummary = modal.getByTestId('multi-repo-inspect-summary');
    await page.waitForFunction(
      () => {
        const summary = globalThis.document.querySelector(
          '[data-testid="multi-repo-inspect-summary"]'
        );
        return (summary?.textContent || '').includes('有未提交改动（2）');
      },
      null,
      { timeout: 10_000 }
    );
    assert.match((await inspectSummary.textContent()) || '', /有未提交改动（2）/);
    assert.equal(await modal.getByTestId('multi-repo-inspect-member').count(), 3);
    assert.ok(((await inspectLocator.textContent()) || '').includes(branch));
    assert.ok(((await inspectLocator.textContent()) || '').includes(folderRoot));
    const inspectMember = (name) =>
      modal.locator(`[data-testid="multi-repo-inspect-member"][data-member-name="${name}"]`);
    for (const [name, modifiedFile, newFile] of [
      ['repo-a', 'a.txt', 'new-a.txt'],
      ['repo-b', 'b.txt', 'new-b.txt']
    ]) {
      const member = inspectMember(name);
      await waitForVisibleText(member, `${name} inspect 成员`);
      assert.equal(await member.getAttribute('data-member-name'), name);
      const text = (await member.textContent()) || '';
      assert.match(text, /Git/);
      assert.match(text, /worktree/);
      assert.match(text, /有未提交改动 2/);
      assert.ok(text.includes(modifiedFile), `${name} inspect 未显示 ${modifiedFile}`);
      assert.ok(text.includes(newFile), `${name} inspect 未显示 ${newFile}`);
    }
    const sharedInspectMember = inspectMember('docs-shared');
    const sharedInspectText = (await sharedInspectMember.textContent()) || '';
    assert.equal(await sharedInspectMember.getAttribute('data-member-name'), 'docs-shared');
    assert.match(sharedInspectText, /目录/);
    assert.match(sharedInspectText, /linked/);
    assert.match(sharedInspectText, /干净/);
    await assertNoHorizontalOverflow(page, '1440px 多仓 dirty inspect', 1440);
    await assertLocatorWithinViewport(modal, '1440px 多仓弹窗', 1440, 1000);
    const desktopScreenshot = path.join(artifactsDir, 'w57-multirepo-1440-dirty.png');
    await page.screenshot({ path: desktopScreenshot, fullPage: false });
    screenshotPaths.push(desktopScreenshot);

    const commitPath = `/multi-repo/task-folders/${encodeURIComponent(createdFolder.id)}/commit`;
    await modal.getByTestId('multi-repo-commit').click();
    const commitPanel = modal.getByTestId('multi-repo-commit-panel');
    await waitForVisibleText(commitPanel, '提交确认面板');
    assert.equal(
      await modal.getByTestId('multi-repo-commit-message').inputValue(),
      `Multi-repo task: ${branch}`
    );
    const commitCountBeforeCancel = countRequests(observedRequests, 'POST', commitPath);
    await modal.getByTestId('multi-repo-commit-cancel').click();
    await commitPanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(
      countRequests(observedRequests, 'POST', commitPath),
      commitCountBeforeCancel,
      '取消提交确认仍发出了 POST /commit'
    );
    assert.equal(await modal.getByTestId('multi-repo-commit-result').count(), 0);

    await modal.getByTestId('multi-repo-commit').click();
    await waitForVisibleText(commitPanel, '再次打开提交确认面板');
    await modal.getByTestId('multi-repo-commit-message').fill(commitMessage);
    const postCommitDetailPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      detailPath,
      30_000
    );
    const commitResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      commitPath,
      '批量提交多仓改动',
      () => modal.getByTestId('multi-repo-commit-confirm').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-commit-confirm', '提交中…', '批量提交多仓改动');
        assert.equal(
          await modal.getByTestId('multi-repo-commit-cancel').isDisabled(),
          true,
          '提交处理中取消按钮未禁用'
        );
        assert.equal(
          await modal.getByTestId('multi-repo-commit-message').isDisabled(),
          true,
          '提交处理中消息输入框未禁用'
        );
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-commit-confirm');
      }
    );
    assertResponseOk(commitResponse, '批量提交多仓改动', 200);
    const commitPayload = await commitResponse.json();
    assert.equal(commitPayload.inspect.clean, true, '提交成功响应 inspect 仍不干净');
    assert.equal(commitPayload.results.length, 3);
    const commitResultByName = Object.fromEntries(
      commitPayload.results.map((result) => [result.name, result])
    );
    assert.equal(commitResultByName['repo-a'].committed, true);
    assert.equal(commitResultByName['repo-b'].committed, true);
    assert.match(commitResultByName['repo-a'].sha, /^[0-9a-f]{40}$/);
    assert.match(commitResultByName['repo-b'].sha, /^[0-9a-f]{40}$/);
    assert.equal(commitResultByName['docs-shared'].committed, false);
    assert.equal(commitResultByName['docs-shared'].skipped, 'non_git');
    assert.equal(commitPayload.taskFolder.lastCommitMessage, commitMessage);
    assert.equal(
      countRequests(observedRequests, 'POST', commitPath),
      commitCountBeforeCancel + 1,
      '提交取消/重复点击期间请求计数异常'
    );
    assert.deepEqual(matchingRequests(observedRequests, 'POST', commitPath).at(-1).body, {
      message: commitMessage,
      confirm: true
    });

    const commitResult = modal.getByTestId('multi-repo-commit-result');
    await waitForVisibleText(commitResult, '批量提交结果');
    assert.equal(await commitResult.getAttribute('role'), 'status');
    assert.match((await commitResult.textContent()) || '', /提交结果/);
    for (const name of ['repo-a', 'repo-b']) {
      const row = commitResult.locator(`li[data-member-name="${name}"]`);
      await waitForVisibleText(row, `${name} 提交结果`);
      assert.ok(
        ((await row.textContent()) || '').includes(
          `已提交 ${commitResultByName[name].sha.slice(0, 7)}`
        ),
        `${name} 提交结果未显示短 SHA`
      );
    }
    const sharedCommitRow = commitResult.locator('li[data-member-name="docs-shared"]');
    assert.match((await sharedCommitRow.textContent()) || '', /已跳过：非 Git/);

    const postCommitDetailResponse = await postCommitDetailPromise;
    assertResponseOk(postCommitDetailResponse, '提交后自动刷新 inspect', 200);
    await page.waitForFunction(
      () => {
        const refresh = globalThis.document.querySelector('[data-testid="multi-repo-refresh"]');
        return Boolean(refresh && !refresh.disabled);
      },
      null,
      { timeout: 10_000 }
    );
    const commitMessageA = git(worktreeA, ['log', '-1', '--pretty=%s'], gitEnv).trim();
    const commitMessageB = git(worktreeB, ['log', '-1', '--pretty=%s'], gitEnv).trim();
    assert.equal(commitMessageA, commitMessage, 'repo-a 最新提交消息不一致');
    assert.equal(commitMessageB, commitMessage, 'repo-b 最新提交消息不一致');
    assert.equal(
      git(worktreeA, ['rev-parse', 'HEAD'], gitEnv).trim(),
      commitResultByName['repo-a'].sha,
      'repo-a HEAD 与提交响应 SHA 不一致'
    );
    assert.equal(
      git(worktreeB, ['rev-parse', 'HEAD'], gitEnv).trim(),
      commitResultByName['repo-b'].sha,
      'repo-b HEAD 与提交响应 SHA 不一致'
    );
    assertGitClean(worktreeA, gitEnv, 'repo-a 提交后');
    assertGitClean(worktreeB, gitEnv, 'repo-b 提交后');

    const cleanRefreshPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      detailPath,
      20_000
    );
    await modal.getByTestId('multi-repo-refresh').click();
    const cleanRefreshResponse = await cleanRefreshPromise;
    assertResponseOk(cleanRefreshResponse, '提交后手动刷新 inspect', 200);
    const cleanInspectPayload = await cleanRefreshResponse.json();
    assert.equal(cleanInspectPayload.inspect.clean, true);
    await page.waitForFunction(
      () =>
        (
          globalThis.document.querySelector('[data-testid="multi-repo-inspect-summary"]')
            ?.textContent || ''
        ).includes('干净'),
      null,
      { timeout: 10_000 }
    );
    assert.match((await inspectSummary.textContent()) || '', /干净/);
    for (const name of ['repo-a', 'repo-b']) {
      const memberText = (await inspectMember(name).textContent()) || '';
      assert.match(memberText, /干净/);
      assert.match(memberText, /领先 1 个提交/);
      const cleanMember = cleanInspectPayload.inspect.members.find(
        (member) => member.name === name
      );
      assert.ok(memberText.includes(cleanMember.head), `${name} 干净 inspect 未显示 HEAD`);
    }

    globalThis.console.log('4/7 删除保护、release dirty/unmerged 保护与 force 释放');
    const projectPath = `/multi-repo/projects/${encodeURIComponent(createdProject.id)}`;
    const deleteCountBeforeCancel = countRequests(observedRequests, 'DELETE', projectPath);
    await modal.getByTestId('multi-repo-delete-project').click();
    let deletePanel = modal.getByTestId('multi-repo-delete-panel');
    await waitForVisibleText(deletePanel, '删除项目确认面板');
    assert.match((await deletePanel.textContent()) || '', /不会删除任何源目录/);
    await modal.getByTestId('multi-repo-delete-cancel').click();
    await deletePanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(
      countRequests(observedRequests, 'DELETE', projectPath),
      deleteCountBeforeCancel,
      '取消删除项目仍发出 DELETE 请求'
    );

    await modal.getByTestId('multi-repo-delete-project').click();
    await waitForVisibleText(deletePanel, '再次打开删除项目确认');
    const deleteConsoleStart = consoleErrors.length;
    const deleteHttpStart = httpErrors.length;
    const deleteActiveResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      projectPath,
      '尝试删除含 active Task Folder 的项目',
      () => modal.getByTestId('multi-repo-delete-confirm').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-delete-confirm', '删除中…', '删除项目');
        assert.equal(await modal.getByTestId('multi-repo-delete-cancel').isDisabled(), true);
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-delete-confirm');
      }
    );
    assert.equal(deleteActiveResponse.status(), 409, '删除含 active Task Folder 的项目未返回 409');
    const deleteActivePayload = await deleteActiveResponse.json();
    assert.equal(deleteActivePayload.code, 'project_has_active_task_folders');
    assert.equal(
      countRequests(observedRequests, 'DELETE', projectPath),
      deleteCountBeforeCancel + 1,
      'active 项目删除处理中重复点击产生了多次 DELETE'
    );
    let actionError = modal.getByTestId('multi-repo-action-error');
    await waitForVisibleText(actionError, 'active 项目删除错误');
    assert.equal(await actionError.getAttribute('role'), 'alert');
    assert.match(
      (await actionError.textContent()) || '',
      /仍有使用中的 Task Folder，先释放后再删除项目/
    );
    assert.equal(await deletePanel.isVisible(), true, 'active 删除失败后确认面板应保留');
    assert.equal(
      await modal.getByTestId('multi-repo-delete-confirm').isDisabled(),
      false,
      'active 删除失败后确认按钮未恢复'
    );
    await consumeExpectedHttpFailure({
      consoleErrors,
      httpErrors,
      consoleStart: deleteConsoleStart,
      httpStart: deleteHttpStart,
      expectedStatus: 409,
      method: 'DELETE',
      pathname: projectPath,
      label: '删除 active 项目 409'
    });
    await modal.getByTestId('multi-repo-delete-cancel').click();
    await deletePanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await projectItem.count(), 1, 'active 删除失败后项目条目消失了');

    fs.writeFileSync(path.join(worktreeA, 'dirty.txt'), 'uncommitted dirty file\n', 'utf8');
    const releasePath = `/multi-repo/task-folders/${encodeURIComponent(createdFolder.id)}/release`;
    const releaseCountBefore = countRequests(observedRequests, 'POST', releasePath);
    await modal.getByTestId('multi-repo-release').click();
    let releasePanel = modal.getByTestId('multi-repo-release-panel');
    await waitForVisibleText(releasePanel, '释放确认面板');
    assert.match((await releasePanel.textContent()) || '', /保留分支与提交/);
    assert.equal(await modal.getByTestId('multi-repo-release-force').isChecked(), false);
    await modal.getByTestId('multi-repo-release-cancel').click();
    await releasePanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(
      countRequests(observedRequests, 'POST', releasePath),
      releaseCountBefore,
      '取消释放仍发出了 POST /release'
    );

    await modal.getByTestId('multi-repo-release').click();
    await waitForVisibleText(releasePanel, '再次打开释放确认面板');
    const dirtyConsoleStart = consoleErrors.length;
    const dirtyHttpStart = httpErrors.length;
    const dirtyReleaseResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      releasePath,
      'dirty worktree 释放保护',
      () => modal.getByTestId('multi-repo-release-confirm').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-release-confirm', '释放中…', '释放 Task Folder');
        assert.equal(await modal.getByTestId('multi-repo-release-cancel').isDisabled(), true);
        assert.equal(await modal.getByTestId('multi-repo-release-force').isDisabled(), true);
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-release-confirm');
      }
    );
    assert.equal(dirtyReleaseResponse.status(), 409, '脏 worktree 释放未返回 409');
    const dirtyReleasePayload = await dirtyReleaseResponse.json();
    assert.equal(dirtyReleasePayload.code, 'worktree_dirty');
    assert.deepEqual(dirtyReleasePayload.details.members, ['repo-a']);
    actionError = modal.getByTestId('multi-repo-action-error');
    await waitForVisibleText(actionError, 'worktree_dirty 错误提示');
    let actionErrorText = (await actionError.textContent()) || '';
    assert.match(actionErrorText, /以下成员有未提交改动，已拒绝释放/);
    assert.match(actionErrorText, /repo-a/);
    assert.equal(await releasePanel.isVisible(), true, 'dirty 释放失败后确认面板应保留');
    assert.equal(fs.existsSync(path.join(worktreeA, 'dirty.txt')), true, 'dirty.txt 被错误删除');
    assert.equal(fs.existsSync(worktreeA), true, 'repo-a worktree 被错误删除');
    assert.equal(fs.lstatSync(sharedLink).isSymbolicLink(), true, 'docs-shared 链接被错误删除');
    const activeAfterDirty = assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, detailPath),
      'dirty 保护后读取 Task Folder',
      200
    );
    assert.equal(activeAfterDirty.taskFolder.status, 'active');
    await consumeExpectedHttpFailure({
      consoleErrors,
      httpErrors,
      consoleStart: dirtyConsoleStart,
      httpStart: dirtyHttpStart,
      expectedStatus: 409,
      method: 'POST',
      pathname: releasePath,
      label: 'dirty release 409'
    });

    fs.unlinkSync(path.join(worktreeA, 'dirty.txt'));
    assertGitClean(worktreeA, gitEnv, '清理 dirty.txt 后 repo-a');
    const unmergedConsoleStart = consoleErrors.length;
    const unmergedHttpStart = httpErrors.length;
    const unmergedReleaseResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      releasePath,
      'unmerged commits 释放保护',
      () => modal.getByTestId('multi-repo-release-confirm').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-release-confirm', '释放中…', '重试无 force 释放');
        await dispatchDuplicateClick(page, 'multi-repo-release-confirm');
      }
    );
    assert.equal(unmergedReleaseResponse.status(), 409, '领先提交未 force 释放未返回 409');
    const unmergedReleasePayload = await unmergedReleaseResponse.json();
    assert.equal(unmergedReleasePayload.code, 'unmerged_commits');
    assert.deepEqual([...unmergedReleasePayload.details.members].sort(), ['repo-a', 'repo-b']);
    await page.waitForFunction(
      () =>
        (
          globalThis.document.querySelector('[data-testid="multi-repo-action-error"]')
            ?.textContent || ''
        ).includes('有未合并提交'),
      null,
      { timeout: 5000 }
    );
    actionErrorText = (await actionError.textContent()) || '';
    assert.match(actionErrorText, /有未合并提交（2 个成员领先：/);
    assert.match(actionErrorText, /repo-a/);
    assert.match(actionErrorText, /repo-b/);
    assert.match(actionErrorText, /勾选强制释放/);
    assert.equal(fs.existsSync(worktreeA), true, 'unmerged 保护后 repo-a worktree 被删除');
    assert.equal(fs.existsSync(worktreeB), true, 'unmerged 保护后 repo-b worktree 被删除');
    assert.equal(
      fs.lstatSync(sharedLink).isSymbolicLink(),
      true,
      'unmerged 保护后 docs-shared 被删除'
    );
    const activeAfterUnmerged = assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, detailPath),
      'unmerged 保护后读取 Task Folder',
      200
    );
    assert.equal(activeAfterUnmerged.taskFolder.status, 'active');
    await consumeExpectedHttpFailure({
      consoleErrors,
      httpErrors,
      consoleStart: unmergedConsoleStart,
      httpStart: unmergedHttpStart,
      expectedStatus: 409,
      method: 'POST',
      pathname: releasePath,
      label: 'unmerged release 409'
    });

    const userNote = path.join(folderRoot, 'user-note.txt');
    fs.writeFileSync(userNote, 'keep this residual file\n', 'utf8');
    const releaseForce = modal.getByTestId('multi-repo-release-force');
    await releaseForce.check();
    assert.equal(await releaseForce.isChecked(), true, 'release force 勾选失败');
    const postReleaseDetailPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      detailPath,
      30_000
    );
    const forceReleaseResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      releasePath,
      'force 释放 Task Folder',
      () => modal.getByTestId('multi-repo-release-confirm').click(),
      async () => {
        await waitForButtonBusy(
          page,
          'multi-repo-release-confirm',
          '释放中…',
          'force 释放 Task Folder'
        );
        assert.equal(await releaseForce.isDisabled(), true);
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-release-confirm');
      }
    );
    assertResponseOk(forceReleaseResponse, 'force 释放 Task Folder', 200);
    const forceReleasePayload = await forceReleaseResponse.json();
    assert.equal(forceReleasePayload.released, true);
    assert.equal(forceReleasePayload.residual, true);
    assert.equal(forceReleasePayload.taskFolder.status, 'released');
    assert.ok(forceReleasePayload.taskFolder.releasedAt, 'release 响应缺少 releasedAt');
    assert.equal(
      countRequests(observedRequests, 'POST', releasePath),
      releaseCountBefore + 3,
      '释放取消/保护/成功请求计数异常'
    );
    const releaseRequests = matchingRequests(observedRequests, 'POST', releasePath);
    assert.deepEqual(releaseRequests[0].body, { confirm: true });
    assert.deepEqual(releaseRequests[1].body, { confirm: true });
    assert.deepEqual(releaseRequests[2].body, { confirm: true, force: true });

    const releaseSuccess = modal.getByTestId('multi-repo-release-success');
    await waitForVisibleText(releaseSuccess, 'Task Folder 释放成功提示');
    assert.equal(await releaseSuccess.getAttribute('role'), 'status');
    const releaseSuccessText = (await releaseSuccess.textContent()) || '';
    assert.match(releaseSuccessText, /已释放 Task Folder，分支已保留/);
    assert.match(releaseSuccessText, /根目录仍有文件保留/);
    await waitForVisibleText(modal.getByTestId('multi-repo-released-hint'), '已释放提示');
    assert.equal(await modal.getByTestId('multi-repo-commit').isDisabled(), true);
    assert.equal(await modal.getByTestId('multi-repo-release').isDisabled(), true);
    assert.equal(await modal.getByTestId('multi-repo-action-error').count(), 0);
    assert.equal(await folderItem.getAttribute('aria-pressed'), 'true');
    assert.match((await folderItem.textContent()) || '', /已释放/);
    const postReleaseDetailResponse = await postReleaseDetailPromise;
    assertResponseOk(postReleaseDetailResponse, '释放后自动刷新 inspect', 200);
    await page.waitForFunction(
      () =>
        (
          globalThis.document.querySelector('[data-testid="multi-repo-inspect-summary"]')
            ?.textContent || ''
        ).includes('缺失成员（3）'),
      null,
      { timeout: 10_000 }
    );

    assertPathAbsent(worktreeA, '释放后 repo-a worktree');
    assertPathAbsent(worktreeB, '释放后 repo-b worktree');
    assertPathAbsent(sharedLink, '释放后 docs-shared 符号链接');
    assertWorktreeAbsent(repoA, worktreeA, gitEnv, 'repo-a');
    assertWorktreeAbsent(repoB, worktreeB, gitEnv, 'repo-b');
    assert.equal(
      fs.readFileSync(path.join(docsShared, 'shared.txt'), 'utf8'),
      'shared docs content\n',
      '释放后源 docs-shared/shared.txt 丢失或内容变化'
    );
    assert.equal(fs.readFileSync(userNote, 'utf8'), 'keep this residual file\n');
    assert.equal(fs.existsSync(folderRoot), true, '残留用户文件时 Task Folder 根目录不应删除');

    for (const [name, sourceRepo, committedSha] of [
      ['repo-a', repoA, commitResultByName['repo-a'].sha],
      ['repo-b', repoB, commitResultByName['repo-b'].sha]
    ]) {
      const ref = `refs/heads/${branch}`;
      const refSha = git(sourceRepo, ['rev-parse', '--verify', ref], gitEnv).trim();
      assert.equal(refSha, committedSha, `${name} 释放后分支 ref 未保留提交`);
      assert.equal(
        git(sourceRepo, ['log', '-1', '--pretty=%s', ref], gitEnv).trim(),
        commitMessage,
        `${name} 释放后分支提交消息变化`
      );
    }
    const releasedDetail = assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, detailPath),
      '释放后读取 Task Folder 详情',
      200
    );
    assert.equal(releasedDetail.taskFolder.status, 'released');
    assert.ok(releasedDetail.taskFolder.releasedAt, '释放后详情缺少 releasedAt');
    assert.equal(releasedDetail.taskFolder.lastCommitMessage, commitMessage);
    const releasedList = assertBridgeOk(
      await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/multi-repo/projects/${encodeURIComponent(createdProject.id)}/task-folders`
      ),
      '释放后读取 Task Folder 历史',
      200
    );
    assert.equal(
      releasedList.taskFolders.find((folder) => folder.id === createdFolder.id)?.status,
      'released'
    );

    globalThis.console.log('5/7 390px 下扫描、查看项目与 released inspect');
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForAnimationFrames(page);
    await assertNoHorizontalOverflow(page, '390px 多仓弹窗页面', 390);
    await assertLocatorWithinViewport(modal, '390px 多仓弹窗', 390, 844);
    const mobileBody = modal.locator('.ao-multi-body');
    await assertLocatorHasNoHorizontalOverflow(mobileBody, '390px 多仓弹窗主体');
    for (const [label, locator] of [
      ['390px 弹窗布局', modal.locator('.ao-multi-layout')],
      ['390px 项目区', modal.locator('.ao-multi-project-pane')],
      ['390px 检查区', modal.locator('.ao-multi-inspect-pane')],
      ['390px 项目列表', modal.getByTestId('multi-repo-project-list')],
      ['390px Task Folder 列表', modal.getByTestId('multi-repo-task-folder-list')],
      ['390px inspect 成员列表', inspectLocator.locator('.ao-multi-inspect-members')]
    ]) {
      await assertLocatorWithinViewport(locator, label, 390);
      await assertLocatorHasNoHorizontalOverflow(locator, label);
    }

    await rootInput.fill(projectsRoot);
    const mobileScanCountBefore = countRequests(observedRequests, 'POST', '/multi-repo/scan');
    const mobileScanResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'POST',
      '/multi-repo/scan',
      '390px 扫描父目录',
      () => scanButton.click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-scan', '扫描中…', '390px 扫描父目录');
        await assertNoHorizontalOverflow(page, '390px 扫描处理中页面', 390);
      }
    );
    assertResponseOk(mobileScanResponse, '390px 扫描父目录', 200);
    assert.equal(
      countRequests(observedRequests, 'POST', '/multi-repo/scan'),
      mobileScanCountBefore + 1,
      '390px 扫描请求次数异常'
    );
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="multi-repo-member-option"]').length ===
        3,
      null,
      { timeout: 10_000 }
    );
    for (const option of await modal.getByTestId('multi-repo-member-option').all()) {
      await assertLocatorWithinViewport(option, '390px 扫描成员项', 390);
      await assertLocatorHasNoHorizontalOverflow(option, '390px 扫描成员项');
    }
    await assertNoHorizontalOverflow(page, '390px 扫描完成后页面', 390);

    await projectItem.click();
    assert.equal(await projectItem.getAttribute('aria-pressed'), 'true');
    const mobileDetailPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      detailPath,
      20_000
    );
    await folderItem.click();
    const mobileDetailResponse = await mobileDetailPromise;
    assertResponseOk(mobileDetailResponse, '390px 点击 Task Folder 查看 inspect', 200);
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="multi-repo-inspect-member"]').length ===
        3,
      null,
      { timeout: 10_000 }
    );
    assert.match((await inspectSummary.textContent()) || '', /缺失成员（3）/);
    await waitForVisibleText(modal.getByTestId('multi-repo-released-hint'), '390px 已释放提示');
    assert.equal(await modal.getByTestId('multi-repo-commit').isDisabled(), true);
    assert.equal(await modal.getByTestId('multi-repo-release').isDisabled(), true);
    for (const member of await modal.getByTestId('multi-repo-inspect-member').all()) {
      await assertLocatorWithinViewport(member, '390px inspect 成员', 390);
      await assertLocatorHasNoHorizontalOverflow(member, '390px inspect 成员');
    }
    const mobileRefreshPromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'GET',
      detailPath,
      20_000
    );
    await modal.getByTestId('multi-repo-refresh').click();
    const mobileRefreshResponse = await mobileRefreshPromise;
    assertResponseOk(mobileRefreshResponse, '390px 刷新 inspect', 200);
    await page.waitForFunction(
      () => {
        const button = globalThis.document.querySelector('[data-testid="multi-repo-refresh"]');
        return Boolean(button && !button.disabled);
      },
      null,
      { timeout: 10_000 }
    );
    await waitForAnimationFrames(page);
    await assertNoHorizontalOverflow(page, '390px 刷新 inspect 后页面', 390);

    await mobileBody.evaluate((node) => {
      node.scrollTop = 0;
    });
    await waitForAnimationFrames(page);
    const mobileOverviewShot = path.join(artifactsDir, 'w57-multirepo-390-overview.png');
    await page.screenshot({ path: mobileOverviewShot, fullPage: false });
    screenshotPaths.push(mobileOverviewShot);
    await inspectLocator.scrollIntoViewIfNeeded();
    await waitForAnimationFrames(page);
    const mobileInspectShot = path.join(artifactsDir, 'w57-multirepo-390-inspect.png');
    await page.screenshot({ path: mobileInspectShot, fullPage: false });
    screenshotPaths.push(mobileInspectShot);
    await assertNoHorizontalOverflow(page, '390px 多仓弹窗最终页面', 390);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await waitForAnimationFrames(page);
    await assertNoHorizontalOverflow(page, '返回 1440px 后页面', 1440);

    globalThis.console.log('6/7 删除已释放项目并核对源仓库、源目录与残留文件保留');
    const deleteTotalBeforeCancel = countRequests(observedRequests, 'DELETE', projectPath);
    await modal.getByTestId('multi-repo-delete-project').click();
    deletePanel = modal.getByTestId('multi-repo-delete-panel');
    await waitForVisibleText(deletePanel, '释放后删除项目确认面板');
    await modal.getByTestId('multi-repo-delete-cancel').click();
    await deletePanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(
      countRequests(observedRequests, 'DELETE', projectPath),
      deleteTotalBeforeCancel,
      '释放后取消删除仍发出了 DELETE'
    );

    await modal.getByTestId('multi-repo-delete-project').click();
    await waitForVisibleText(deletePanel, '释放后再次打开删除确认');
    // Verify the follow-up list refresh via observed requests + direct API below.
    // Playwright waitForResponse can miss a GET that races with unroute() after
    // the held DELETE completes, even though the browser received the response.
    const projectsListGetsBeforeDelete = countRequests(
      observedRequests,
      'GET',
      '/multi-repo/projects'
    );
    const deleteReleasedResponse = await triggerBridgeRequest(
      page,
      bridge.baseUrl,
      'DELETE',
      projectPath,
      '删除已释放 Task Folder 的项目',
      () => modal.getByTestId('multi-repo-delete-confirm').click(),
      async () => {
        await waitForButtonBusy(page, 'multi-repo-delete-confirm', '删除中…', '删除已释放项目');
        assert.equal(await modal.getByTestId('multi-repo-delete-cancel').isDisabled(), true);
        assert.equal(await modal.getAttribute('aria-busy'), 'true');
        await dispatchDuplicateClick(page, 'multi-repo-delete-confirm');
      }
    );
    assertResponseOk(deleteReleasedResponse, '删除已释放项目', 200);
    const deleteReleasedPayload = await deleteReleasedResponse.json();
    assert.equal(deleteReleasedPayload.ok, true);
    assert.equal(deleteReleasedPayload.project.id, createdProject.id);
    assert.equal(
      countRequests(observedRequests, 'DELETE', projectPath),
      deleteTotalBeforeCancel + 1,
      '删除已释放项目请求计数异常'
    );
    const deletedNotice = modal.getByTestId('multi-repo-project-deleted');
    await waitForVisibleText(deletedNotice, '删除项目成功提示');
    assert.equal(await deletedNotice.getAttribute('role'), 'status');
    const deletedNoticeText = (await deletedNotice.textContent()) || '';
    assert.match(deletedNoticeText, /已删除多仓项目“多仓 E2E”记录/);
    assert.match(deletedNoticeText, /不会删除磁盘文件/);
    assert.equal(await modal.getByTestId('multi-repo-project-item').count(), 0);
    assert.equal(await modal.getByTestId('multi-repo-project-detail').count(), 0);
    await waitForProjectEmpty(page);
    {
      const refreshDeadline = Date.now() + 5000;
      while (
        countRequests(observedRequests, 'GET', '/multi-repo/projects') <=
          projectsListGetsBeforeDelete &&
        Date.now() < refreshDeadline
      ) {
        await delay(25);
      }
    }
    assert.ok(
      countRequests(observedRequests, 'GET', '/multi-repo/projects') > projectsListGetsBeforeDelete,
      '删除项目后未观察到 GET /multi-repo/projects 列表刷新请求：' +
        JSON.stringify(observedRequests.slice(-10))
    );

    const projectsAfterDelete = assertBridgeOk(
      await bridgeRequest(bridge.baseUrl, sessionToken, '/multi-repo/projects'),
      '删除后读取多仓项目列表',
      200
    );
    assert.equal(
      projectsAfterDelete.projects.some((project) => project.id === createdProject.id),
      false,
      '删除项目后 GET /multi-repo/projects 仍包含该项目'
    );
    assert.equal(fs.existsSync(repoA), true, '删除项目误删了源 repo-a');
    assert.equal(fs.existsSync(repoB), true, '删除项目误删了源 repo-b');
    assert.equal(fs.existsSync(docsShared), true, '删除项目误删了源 docs-shared');
    assert.equal(
      fs.readFileSync(path.join(docsShared, 'shared.txt'), 'utf8'),
      'shared docs content\n'
    );
    assert.equal(fs.readFileSync(userNote, 'utf8'), 'keep this residual file\n');
    assertGitClean(repoA, gitEnv, '删除项目后源 repo-a');
    assertGitClean(repoB, gitEnv, '删除项目后源 repo-b');
    for (const [name, sourceRepo] of [
      ['repo-a', repoA],
      ['repo-b', repoB]
    ]) {
      assert.equal(
        git(sourceRepo, ['rev-parse', '--verify', `refs/heads/${branch}`], gitEnv).trim(),
        commitResultByName[name].sha,
        `删除项目后 ${name} 保留分支提交变化`
      );
    }

    globalThis.console.log('7/7 核对页面异常、控制台错误、失败请求与截图');
    assert.deepEqual(pageErrors, [], `页面存在未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台存在未白名单错误：${JSON.stringify(consoleErrors)}`);
    assert.deepEqual(httpErrors, [], `页面存在未预期失败请求：${JSON.stringify(httpErrors)}`);

    globalThis.console.log(
      '多仓 Task Folder 真实 E2E 通过：扫描/项目/Task Folder/提交/释放保护/390px'
    );
    globalThis.console.log(
      '  - 扫描与项目：Header 更多操作入口、隐藏/node_modules/普通文件忽略、Git/目录成员、UI 与 GET API 一致'
    );
    globalThis.console.log(
      '  - Task Folder：两个真实 Git worktree、共享分支、docs-shared 符号链接、folder workspace 与 UI 成功态'
    );
    globalThis.console.log(
      '  - Inspect 与提交：dirty 徽标/文件数、取消不发请求、处理中防重、真实 POST commit 200、短 SHA、双仓真实提交且刷新后干净'
    );
    globalThis.console.log(
      '  - 保护与释放：active 删除 409、worktree_dirty 409、unmerged_commits 409、force 释放 200、分支/提交保留、residual 文件保留'
    );
    globalThis.console.log(
      '  - 390px：扫描/查看项目/inspect 无横向溢出，关键按钮可点击，两张移动端截图已保存'
    );
    globalThis.console.log(
      '  - 删除项目：取消不发请求、真实 DELETE 200、列表移除且源仓库/源目录/残留文件保留'
    );
    globalThis.console.log(
      '  - 错误监听：无 pageerror；仅 3 条精确窗口内预期 409 网络控制台错误已白名单，其余控制台/请求错误为 0'
    );
    for (const screenshot of screenshotPaths) {
      globalThis.console.log(`截图：${screenshot}`);
    }
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'w57-multirepo-failure.png');
      await page.screenshot({ path: failureScreenshot, fullPage: true }).catch(() => undefined);
    }
    if (bridge?.capture) {
      const logs = bridge.capture.read().trim().replaceAll(sessionToken, '[REDACTED]');
      if (logs) globalThis.console.error(`bridge.py 日志：\n${logs}`);
    }
    if (server?.capture) {
      const logs = server.capture.read().trim().replaceAll(sessionToken, '[REDACTED]');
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
    `真实 bridge 多仓 Task Folder E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
