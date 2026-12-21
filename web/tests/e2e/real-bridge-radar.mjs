import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
  waitForVisibleText
} from './real-bridge-harness.mjs';

async function waitForText(locator, text, label, timeout = 15_000) {
  await locator
    .filter({ hasText: text })
    .first()
    .waitFor({ state: 'visible', timeout })
    .catch((error) => {
      throw new Error(
        `${label} 未出现文本「${text}」：${error instanceof Error ? error.message : String(error)}`
      );
    });
}

function startMockGitHub() {
  const state = { phase: 1, requests: [], authHeaders: [] };
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const parts = parsed.pathname.split('/').filter(Boolean);
    state.requests.push(parsed.pathname);
    if (req.headers.authorization) state.authHeaders.push(String(req.headers.authorization));
    let data = null;
    if (parts.length >= 3 && parts[0] === 'repos') {
      const repo = `${parts[1]}/${parts[2]}`;
      const phase = state.phase;
      if (parts.length === 3) {
        data = {
          full_name: repo,
          html_url: `https://github.com/${repo}`,
          description: `mock ${repo}`,
          stargazers_count: 100 + phase * 5,
          forks_count: 10,
          open_issues_count: 3,
          pushed_at: '2026-12-19T00:00:00Z'
        };
      } else if (parts.length === 4 && parts[3] === 'releases') {
        data = [
          {
            tag_name: `v1.${phase}`,
            name: `v1.${phase}`,
            published_at: '2026-12-19T00:00:00Z',
            html_url: `https://github.com/${repo}/releases/tag/v1.${phase}`
          }
        ];
      } else if (parts.length === 4 && parts[3] === 'commits') {
        data = [
          {
            sha: `abc000${phase}`,
            html_url: `https://github.com/${repo}/commit/abc000${phase}`,
            commit: {
              message: `mock commit ${phase}`,
              author: { date: '2026-12-19T00:00:00Z' }
            }
          }
        ];
      } else if (parts.length === 4 && parts[3] === 'issues') {
        data = [
          {
            number: 1,
            title: 'mock issue',
            state: 'open',
            updated_at: '2026-12-19T00:00:00Z',
            html_url: `https://github.com/${repo}/issues/1`
          },
          {
            number: 2,
            title: 'mock pr',
            state: 'open',
            updated_at: '2026-12-19T00:00:00Z',
            html_url: `https://github.com/${repo}/pull/2`,
            pull_request: {}
          }
        ];
      }
    }
    if (data === null) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"message":"not found"}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, state, port: address.port });
    });
  });
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 竞品雷达 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const mock = await startMockGitHub();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-radar-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-radar-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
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
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AO_RADAR_GITHUB_API: `http://127.0.0.1:${mock.port}`,
    GITHUB_TOKEN: '',
    GH_TOKEN: ''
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

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });
    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '雷达 E2E 仓库' }
    });
    assert.equal(workspaceResult.status, 201, bridgeFailure('创建临时代码工作区', workspaceResult));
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

    await page.goto(`${serverUrl}?legacy=1`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    globalThis.console.log('打开生态中心 → 竞品雷达');
    await page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true })
      .click();
    await page.getByRole('menu', { name: '更多操作' }).getByTestId('open-ecosystem').click();
    const panel = page.getByTestId('ecosystem-panel');
    await panel.waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('ecosystem-tab-radar').click();
    await waitForVisibleText(page.getByTestId('radar-empty'), '雷达空态', 10_000);
    assert.match(await page.getByTestId('radar-matrix-orca').innerText(), /并行 Agent \/ Worker/);

    globalThis.console.log('生成首份日报并验证链接、能力矩阵与工作台 Run');
    await page.getByTestId('radar-refresh').click();
    await waitForText(
      page.getByTestId('radar-report-markdown'),
      '竞品观察雷达日报 ·',
      '首份雷达日报',
      20_000
    );
    const markdown = page.getByTestId('radar-report-markdown');
    await markdown
      .locator('a[href="https://github.com/stablyai/orca/releases/tag/v1.1"]')
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 });
    await markdown
      .locator('a[href="https://github.com/stablyai/orca/commit/abc0001"]')
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 });
    const firstText = await markdown.innerText();
    assert.ok(!firstText.includes('/pull/'), '日报不应包含 PR 条目');
    assert.ok(!firstText.includes('/issues/1'), '首份基线只展示 release/commit 证据');
    const runIdLine = await page.getByTestId('radar-run-id').innerText();
    assert.match(runIdLine, /run-/);
    const runsResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs');
    assert.equal(runsResult.status, 200, bridgeFailure('读取工作台 Run 列表', runsResult));
    const radarRun = (runsResult.payload.runs || []).find((row) =>
      String(row.objective || '').includes('竞品观察雷达日报')
    );
    assert.ok(radarRun?.id, '未找到竞品雷达工作台 Run');
    assert.ok(runIdLine.includes(radarRun.id), '界面未显示工作台 Run 编号');
    assert.match(String(radarRun.objective), /竞品观察雷达日报/);
    const radarStateFile = path.join(stateDir, 'competitor-radar.json');
    assert.equal(fs.statSync(radarStateFile).mode & 0o777, 0o600);
    await page.screenshot({ path: path.join(artifactsDir, 'radar-baseline-1440.png') });

    globalThis.console.log('更新能力矩阵与增量数据后验证 diff');
    const matrixUpdate = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      '/extensions/radar/matrix',
      {
        method: 'POST',
        body: {
          changes: [
            {
              competitorId: 'cline',
              capabilityId: 'mcp_plugins',
              status: 'partial',
              evidence: 'https://github.com/cline/cline'
            }
          ]
        }
      }
    );
    assert.equal(matrixUpdate.status, 200, bridgeFailure('更新能力矩阵', matrixUpdate));
    mock.state.phase = 2;
    await page.getByTestId('radar-refresh').click();
    await page.waitForFunction(
      () => {
        const node = globalThis.document.querySelector('[data-testid="radar-report-markdown"]');
        const text = node?.textContent || '';
        return text.includes('Stars 110（+5）') && text.includes('v1.2');
      },
      null,
      { timeout: 20_000 }
    );
    const secondText = await page.getByTestId('radar-report-markdown').innerText();
    assert.match(secondText, /Cline · MCP \/ 插件生态：未知 → 部分支持/);
    await markdown
      .locator('a[href="https://github.com/stablyai/orca/releases/tag/v1.2"]')
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 });
    await markdown
      .locator('a[href="https://github.com/cline/cline"]')
      .first()
      .waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(await page.getByTestId('radar-matrix-cline').innerText(), /部分支持/);
    assert.ok(
      (await page
        .getByTestId('radar-matrix-cline')
        .locator('a[href="https://github.com/cline/cline"]')
        .count()) >= 1,
      '能力矩阵卡片缺少证据链接'
    );
    await page.screenshot({ path: path.join(artifactsDir, 'radar-diff-1440.png') });

    globalThis.console.log('验证 390px 布局与真实 bridge 调用');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const layout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="ecosystem-panel"]');
      const rect = dialog ? dialog.getBoundingClientRect() : null;
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        left: rect ? rect.left : -1,
        right: rect ? rect.right : -1
      };
    });
    assert.ok(
      layout.scrollWidth <= layout.innerWidth + 1,
      `390px 雷达面板横向溢出：${JSON.stringify(layout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'radar-390.png') });

    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' && item.pathname === '/extensions/radar' && item.status === 200
      ),
      '页面未通过真实 bridge 读取 GET /extensions/radar'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/radar/refresh' &&
          item.status === 200
      ),
      '页面未通过真实 bridge 调用 POST /extensions/radar/refresh'
    );
    assert.ok(
      mock.state.requests.includes('/repos/stablyai/orca/releases') &&
        mock.state.requests.includes('/repos/stablyai/orca/commits') &&
        mock.state.requests.includes('/repos/stablyai/orca/issues'),
      '雷达未请求 GitHub releases/commits/issues 接口'
    );
    assert.deepEqual(mock.state.authHeaders, [], '未配置令牌时不应发送 Authorization 头');

    await page.getByTestId('ecosystem-close').click();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 竞品雷达 E2E 通过：');
    globalThis.console.log('  - 生成首份日报（指标概览/每日动态/能力矩阵基线），证据链接可点击');
    globalThis.console.log('  - 创建工作台 Run 并在日报中显示 Run 编号');
    globalThis.console.log(
      '  - 更新能力矩阵 + 增量数据后显示 Stars +5、新 Release 链接与矩阵 diff'
    );
    globalThis.console.log('  - 390px 无溢出、competitor-radar.json 0600、零控制台/页面错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'radar-failure.png');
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
    if (browser) await browser.close().catch(() => undefined);
    await stopProcess(server?.child);
    await stopProcess(bridge?.child);
    mock.server.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  globalThis.console.error(
    `真实 bridge 竞品雷达 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
