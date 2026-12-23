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
  repoRoot,
  runBuild,
  runChecked,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  writeExecutable
} from './real-bridge-harness.mjs';

const FAKE_CLAUDE = `#!/usr/bin/env python3
import os, sys

if "--version" in sys.argv[1:]:
    print("fake-claude 1.0")
    sys.exit(0)
if sys.argv[1:3] == ["auth", "status"]:
    print('{"loggedIn": true}')
    sys.exit(0)

with open(os.path.join(os.getcwd(), "race-claude.txt"), "w", encoding="utf-8") as fh:
    fh.write("claude race output\\n")
print("race-claude worker done", flush=True)
sys.exit(0)
`;

const FAKE_CODEX = `#!/usr/bin/env python3
import os, sys

if "--version" in sys.argv[1:]:
    print("fake-codex 1.0")
    sys.exit(0)

with open(os.path.join(os.getcwd(), "race-codex.txt"), "w", encoding="utf-8") as fh:
    fh.write("codex race output\\n")
print("race-codex worker done", flush=True)
sys.exit(0)
`;

const RACE_PROMPT = '同题竞速：分别写出各自的结果文件';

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
      'SKIP 真实 bridge 工作树 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-worktrees-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-worktrees-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  writeExecutable(path.join(binDir, 'claude'), FAKE_CLAUDE);
  writeExecutable(path.join(binDir, 'codex'), FAKE_CODEX);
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
    // 只暴露临时 bin 与系统最小 PATH，避免本机其他 Agent CLI 被探测拖慢或干扰。
    PATH: `${binDir}${path.delimiter}/usr/bin:/bin`,
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    // 让 fake claude / codex 的 readiness 直接为 ready（provider_ready=True）。
    ANTHROPIC_API_KEY: 'sk-ant-worktrees-e2e-fake',
    OPENAI_API_KEY: 'sk-openai-worktrees-e2e-fake'
  };
  // 预建 agentdb（WAL）避免两个并行 Runner 在全新 state 上同时切换 journal_mode 触发
  // SQLite database is locked（agentdb/runner 侧缺陷记录在交付说明中）。
  runChecked(
    process.env.PYTHON || 'python3',
    [
      '-I',
      '-c',
      [
        'import sys',
        `sys.path.insert(0, ${JSON.stringify(repoRoot)})`,
        'import agentdb',
        `conn = agentdb.connect(agentdb.default_db_path(${JSON.stringify(stateDir)}))`,
        'agentdb.init_schema(conn)',
        'conn.close()'
      ].join('\n')
    ],
    { env: bridgeEnv }
  );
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
  const pageErrors = [];
  const consoleErrors = [];
  const observed = [];
  const failedRequests = [];
  const pendingRequests = new Map();
  const requestStarted = new WeakMap();

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '工作树 E2E 仓库' }
    });
    assert.equal(
      workspaceResult.status,
      201,
      bridgeFailure('创建临时工作树工作区', workspaceResult)
    );
    const workspaceId = workspaceResult.payload.workspace?.id;
    assert.ok(workspaceId, '未返回 workspaceId');

    browser = await launchBrowser(chrome);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    page = await context.newPage();
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/favicon\.ico/i.test(text)) return;
      consoleErrors.push(text);
    });
    page.on('request', (request) => {
      try {
        const parsed = new URL(request.url());
        if (parsed.origin !== bridge.baseUrl) return;
        requestStarted.set(request, Date.now());
        pendingRequests.set(request, {
          method: request.method(),
          pathname: parsed.pathname,
          startedAt: Date.now()
        });
      } catch {
        // 非 URL 请求忽略。
      }
    });
    page.on('requestfinished', (request) => pendingRequests.delete(request));
    page.on('requestfailed', (request) => {
      pendingRequests.delete(request);
      let pathname = '';
      try {
        pathname = new URL(request.url()).pathname;
      } catch {
        pathname = request.url();
      }
      failedRequests.push({
        method: request.method(),
        pathname,
        error: request.failure()?.errorText || ''
      });
    });
    page.on('response', (response) => {
      let parsed;
      try {
        parsed = new URL(response.url());
      } catch {
        return;
      }
      if (parsed.origin === bridge.baseUrl) {
        const started = requestStarted.get(response.request());
        observed.push({
          method: response.request().method(),
          pathname: parsed.pathname,
          status: response.status(),
          durationMs: started ? Date.now() - started : null
        });
      }
    });

    globalThis.console.log('打开工作台 → 导航 6 项，工作树入口可用');
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const nav = page.getByTestId('workspace-nav');
    await nav.waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForFunction(
      () =>
        globalThis.document.querySelectorAll('[data-testid="workspace-nav"] .ao-workspace-nav-item')
          .length === 6,
      null,
      { timeout: 15_000 }
    );
    const navItems = nav.locator('.ao-workspace-nav-item');
    assert.equal(await navItems.count(), 6, '导航入口数量应为 6');
    const worktreesNav = page.getByTestId('nav-worktrees');
    assert.equal((await worktreesNav.innerText()).trim(), '工作树');
    assert.match(
      (await worktreesNav.getAttribute('title')) || '',
      /^worktree 状态、PR 与同题竞速/,
      '工作树导航提示文案缺失'
    );
    assert.ok(
      (await nav.innerText()).includes('一个工作区，六个入口'),
      '导航底部缺少「一个工作区，六个入口」'
    );

    globalThis.console.log('工作树看板：空态 → 发起竞速');
    await worktreesNav.click();
    const board = page.getByTestId('worktree-board');
    await board.waitFor({ state: 'visible', timeout: 15_000 });
    const empty = page.getByTestId('worktree-empty');
    await empty.waitFor({ state: 'visible', timeout: 15_000 });

    await page.getByTestId('worktree-race-open').click();
    const raceLauncher = page.getByTestId('race-launcher');
    await raceLauncher.waitFor({ state: 'visible', timeout: 15_000 });

    const claudeAgent = page.getByTestId('race-agent-claude');
    const codexAgent = page.getByTestId('race-agent-codex');
    await claudeAgent.waitFor({ state: 'visible', timeout: 20_000 });
    await codexAgent.waitFor({ state: 'visible', timeout: 20_000 });
    await page.waitForFunction(
      () => {
        const claude = globalThis.document.querySelector('[data-testid="race-agent-claude"]');
        const codex = globalThis.document.querySelector('[data-testid="race-agent-codex"]');
        return Boolean(claude && codex && !claude.disabled && !codex.disabled);
      },
      null,
      { timeout: 20_000 }
    );

    const workspaceSelect = page.getByTestId('race-workspace');
    await page.waitForFunction(
      (expectedId) =>
        Array.from(
          globalThis.document.querySelectorAll('[data-testid="race-workspace"] option')
        ).some((option) => option.value === expectedId),
      workspaceId,
      { timeout: 15_000 }
    );
    if ((await workspaceSelect.inputValue()) !== workspaceId) {
      await workspaceSelect.selectOption(workspaceId);
    }
    await claudeAgent.check();
    await codexAgent.check();
    await page.getByTestId('race-prompt').fill(RACE_PROMPT);
    await page.screenshot({ path: path.join(artifactsDir, 'worktrees-race-1440.png') });
    await page.getByTestId('race-submit').click();

    const raceResult = page.getByTestId('race-result');
    await raceResult.waitFor({ state: 'visible', timeout: 30_000 });
    await waitForText(raceResult, '已启动 2 个竞速 Worker', 10_000);
    assert.equal(await raceResult.locator('[data-testid^="race-result-item-"]').count(), 2);
    await page.screenshot({ path: path.join(artifactsDir, 'worktrees-race-result-1440.png') });

    globalThis.console.log('关闭竞速启动器 → 看板出现 2 张卡片并收敛到 review/done');
    await page.getByTestId('race-close').click();
    await raceLauncher.waitFor({ state: 'hidden', timeout: 10_000 });
    await page.waitForFunction(
      () => {
        const cards = Array.from(globalThis.document.querySelectorAll('article.ao-worktree-card'));
        if (cards.length !== 2) return false;
        return cards.every((card) =>
          ['review', 'done'].includes(card.getAttribute('data-status') || '')
        );
      },
      null,
      { timeout: 60_000 }
    );
    const cards = page.locator('article.ao-worktree-card');
    assert.equal(await cards.count(), 2, '看板应显示 2 张工作树卡片');
    const statuses = await cards.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-status') || '')
    );
    assert.equal(statuses.length, 2);
    for (const status of statuses) {
      assert.ok(['review', 'done'].includes(status), `卡片状态未收敛：${status}`);
    }
    const branches = await page
      .locator('article.ao-worktree-card [data-testid="worktree-card-branch"]')
      .allInnerTexts();
    assert.equal(branches.length, 2, '卡片缺少 branch');
    assert.equal(
      new Set(branches.map((item) => item.trim())).size,
      2,
      `两张卡片应位于不同 branch：${branches.join(' | ')}`
    );
    const boardText = await board.innerText();
    assert.ok(boardText.includes('Claude Code'), '看板缺少 Claude Code 卡片');
    assert.ok(boardText.includes('Codex CLI'), '看板缺少 Codex CLI 卡片');
    await page.screenshot({ path: path.join(artifactsDir, 'worktrees-board-1440.png') });

    globalThis.console.log('刷新页面后重新进入工作树仍有 2 张卡片');
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.getByTestId('workspace-nav').waitFor({ state: 'visible', timeout: 20_000 });
    // v2.1 记住上次视图：刷新后可能已恢复在工作树视图（遮罩盖住顶部导航）。
    const restoredWorktrees = await page
      .getByTestId('worktree-overlay')
      .waitFor({ state: 'visible', timeout: 2500 })
      .then(() => true)
      .catch(() => false);
    if (!restoredWorktrees) {
      await page.getByTestId('nav-worktrees').click();
    }
    const reloadedBoard = page.getByTestId('worktree-board');
    await reloadedBoard.waitFor({ state: 'visible', timeout: 15_000 });
    await page.waitForFunction(
      () => globalThis.document.querySelectorAll('article.ao-worktree-card').length === 2,
      null,
      { timeout: 30_000 }
    );
    const reloadedBranches = await page
      .locator('article.ao-worktree-card [data-testid="worktree-card-branch"]')
      .allInnerTexts();
    assert.deepEqual(
      [...reloadedBranches].map((item) => item.trim()).sort(),
      [...branches].map((item) => item.trim()).sort(),
      '刷新后卡片 branch 不一致'
    );

    globalThis.console.log('打开只读 diff 抽屉并展示 fake 文件 diff');
    const firstCard = page.locator('article.ao-worktree-card').first();
    const firstCardText = await firstCard.innerText();
    const expectedFile = /codex/i.test(firstCardText) ? 'race-codex.txt' : 'race-claude.txt';
    const expectedOutput =
      expectedFile === 'race-codex.txt' ? 'codex race output' : 'claude race output';
    const expectedBranch = (
      await firstCard.locator('[data-testid="worktree-card-branch"]').innerText()
    ).trim();
    await firstCard.locator('[data-testid^="worktree-card-diff-"]').first().click();
    const drawer = page.getByTestId('worktree-diff-drawer');
    await drawer.waitFor({ state: 'visible', timeout: 15_000 });
    const drawerText = await drawer.innerText();
    assert.ok(
      drawerText.includes('只读视图'),
      `diff 抽屉缺少只读视图标识：${drawerText.slice(0, 200)}`
    );
    assert.ok(
      drawerText.includes(expectedBranch),
      `diff 抽屉标题缺少 branch ${expectedBranch}：${drawerText.slice(0, 200)}`
    );
    await waitForText(drawer, expectedFile, 15_000);
    await waitForText(drawer, expectedOutput, 15_000);
    await waitForText(drawer, '只读视图', 5_000);
    await page.screenshot({ path: path.join(artifactsDir, 'worktrees-diff-1440.png') });
    await page.getByTestId('worktree-diff-close').click();
    await drawer.waitFor({ state: 'hidden', timeout: 10_000 });
    await page.getByTestId('worktree-board').waitFor({ state: 'visible', timeout: 10_000 });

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
    await page.screenshot({ path: path.join(artifactsDir, 'worktrees-390.png') });

    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' &&
          item.pathname === '/extensions/workbench/worktrees' &&
          item.status === 200
      ),
      '页面未通过真实 bridge 读取工作树列表'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/workbench/race' &&
          item.status === 201
      ),
      '页面未通过真实 bridge 发起同题竞速'
    );
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 工作树 E2E 通过：');
    globalThis.console.log('  - 导航 6 项与「一个工作区，六个入口」，工作树看板空态');
    globalThis.console.log(
      '  - 同题竞速 claude + codex 启动 2 个 Worker，2 张卡片不同 branch 并收敛 review/done'
    );
    globalThis.console.log('  - 刷新恢复 2 张卡片，只读 diff 抽屉显示 fake 文件 diff');
    globalThis.console.log('  - 390px 无溢出、零控制台错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'worktrees-failure.png');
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
    try {
      const workspacesPath = path.join(stateDir, 'code-workspaces.json');
      if (fs.existsSync(workspacesPath)) {
        const data = JSON.parse(fs.readFileSync(workspacesPath, 'utf8'));
        for (const run of data.runs || []) {
          const readTail = (candidate, limit = 1200) => {
            try {
              if (typeof candidate === 'string' && candidate && fs.existsSync(candidate)) {
                return fs.readFileSync(candidate, 'utf8').slice(-limit);
              }
            } catch {
              // 忽略诊断读取失败。
            }
            return '';
          };
          const agentLogTail = readTail(run.agentLog);
          const runnerLogTail = readTail(run.log, 2000);
          globalThis.console.error(
            `codeRun ${run.id}: status=${run.status} failReason=${run.failReason || ''} reviewReason=${run.reviewReason || ''} agentCmd=${run.agentCmd || ''}${agentLogTail ? `\n  agentLog: ${agentLogTail}` : ''}${runnerLogTail ? `\n  runnerLog: ${runnerLogTail}` : ''}`
          );
        }
      }
      const orchestrationPath = path.join(stateDir, 'orchestration.json');
      if (fs.existsSync(orchestrationPath)) {
        const data = JSON.parse(fs.readFileSync(orchestrationPath, 'utf8'));
        for (const dispatch of data.dispatches || []) {
          globalThis.console.error(
            `dispatch ${dispatch.id}: status=${dispatch.status} error=${dispatch.error || ''} failedStage=${dispatch.failedStage || ''}`
          );
        }
      }
      if (pendingRequests.size) {
        globalThis.console.error(
          `未完成请求：${JSON.stringify(
            Array.from(pendingRequests.values()).map((item) => ({
              ...item,
              elapsedMs: Date.now() - item.startedAt
            }))
          )}`
        );
      }
      if (failedRequests.length) {
        globalThis.console.error(`失败请求：${JSON.stringify(failedRequests)}`);
      }
      const slow = observed.filter((item) => (item.durationMs || 0) > 3000);
      if (slow.length) {
        globalThis.console.error(`慢请求：${JSON.stringify(slow)}`);
      }
    } catch (diagnosticError) {
      globalThis.console.error(`读取失败诊断信息失败：${String(diagnosticError)}`);
    }
    if (failureScreenshot) globalThis.console.error(`失败截图：${failureScreenshot}`);
    throw error;
  } finally {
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
    `真实 bridge 工作树 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
