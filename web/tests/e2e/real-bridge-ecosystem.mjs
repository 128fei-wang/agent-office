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
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  waitForVisibleText
} from './real-bridge-harness.mjs';

async function waitForText(locator, text, label, timeout = 10_000) {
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

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 生态中心 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ecosystem-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ecosystem-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  makeGitRepo(repoDir);
  const pythonBin =
    (
      spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], {
        encoding: 'utf8'
      }).stdout || ''
    ).trim() || 'python3';
  const mcpScript = path.join(tempRoot, 'fake_mcp.py');
  fs.writeFileSync(
    mcpScript,
    "import os, time\nprint('MCP_READY_MARKER', flush=True)\nprint('TOKEN=' + os.environ.get('MCP_TEST_TOKEN', ''), flush=True)\ntime.sleep(120)\n",
    { encoding: 'utf8' }
  );
  const mcpSecret = 'super-secret-e2e-token';
  const pluginSource = path.join(tempRoot, 'plugin-src');
  fs.mkdirSync(path.join(pluginSource, 'skills'), { recursive: true });
  fs.writeFileSync(
    path.join(pluginSource, 'agent-office-plugin.json'),
    JSON.stringify(
      {
        id: 'e2e-plugin',
        name: 'E2E 插件',
        version: '1.0.0',
        description: '真实 bridge 插件安装测试',
        entry: 'main.py',
        skills: ['skills/demo.md'],
        permissions: ['filesystem:read']
      },
      null,
      2
    ),
    { encoding: 'utf8' }
  );
  fs.writeFileSync(path.join(pluginSource, 'main.py'), "print('not executed')\n", {
    encoding: 'utf8'
  });
  fs.writeFileSync(path.join(pluginSource, 'skills', 'demo.md'), '# Demo\n', {
    encoding: 'utf8'
  });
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

  try {
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: '生态 E2E 仓库' }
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

    globalThis.console.log('打开 Header 更多菜单 → 生态中心');
    await page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true })
      .click();
    const menu = page.getByRole('menu', { name: '更多操作' });
    const entry = menu.getByTestId('open-ecosystem');
    await waitForVisibleText(entry, '更多菜单中的生态中心入口');
    await entry.click();
    const panel = page.getByTestId('ecosystem-panel');
    await panel.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForVisibleText(page.getByTestId('automation-empty'), '自动化空态');
    assert.equal(
      await page.getByTestId('ecosystem-tab-automations').getAttribute('aria-selected'),
      'true'
    );

    globalThis.console.log('创建自动化并立即运行');
    await page.getByTestId('ecosystem-new-automation').click();
    await page.getByTestId('automation-name').fill('生态 E2E 自动化');
    await page.getByTestId('automation-trigger-type').selectOption('interval');
    await page.getByTestId('automation-every-seconds').fill('3600');
    await page.getByTestId('automation-action-type').selectOption('create_run');
    const workspaceField = page.getByTestId('automation-workspace');
    const workspaceTag = await workspaceField.evaluate((element) => element.tagName);
    if (workspaceTag === 'SELECT') {
      await workspaceField.selectOption(workspaceId);
    } else {
      await workspaceField.fill(workspaceId);
    }
    await page.getByTestId('automation-objective').fill('生态 E2E 自动化运行 {{title}}');
    await page.getByTestId('automation-submit').click();
    const automationCard = page.locator('[data-testid^="automation-card-"]').first();
    await waitForVisibleText(automationCard, '自动化卡片', 10_000);
    assert.match(await automationCard.innerText(), /生态 E2E 自动化/);
    const automationId = (await automationCard.getAttribute('data-testid'))?.replace(
      'automation-card-',
      ''
    );
    assert.ok(automationId, '未读取到自动化 id');
    await page.getByTestId(`automation-run-${automationId}`).click();
    await waitForVisibleText(page.getByTestId('ecosystem-notice'), '触发提示', 10_000);
    await page.waitForFunction(
      () => {
        const runs = globalThis.document.querySelector('[data-testid="automation-runs"]');
        return Boolean(runs?.textContent?.includes('生态 E2E 自动化'));
      },
      null,
      { timeout: 10_000 }
    );
    await page.getByTestId(`automation-toggle-${automationId}`).click();
    await waitForVisibleText(automationCard.getByText('已停用'), '停用状态', 10_000);
    await page.screenshot({ path: path.join(artifactsDir, 'ecosystem-automations-1440.png') });

    const runsApi = await bridgeRequest(bridge.baseUrl, sessionToken, '/automations/runs?limit=5');
    assert.equal(runsApi.status, 200, bridgeFailure('读取自动化执行记录', runsApi));
    assert.ok(
      (runsApi.payload.runs || []).some(
        (row) => row.automationName === '生态 E2E 自动化' && row.status === 'ok'
      ),
      '真实自动化执行记录未写入'
    );
    const automationsState = path.join(stateDir, 'automations.json');
    assert.equal(fs.statSync(automationsState).mode & 0o777, 0o600);

    globalThis.console.log('安装内置 skill 并创建脱敏 MCP 服务器');
    await page.getByTestId('ecosystem-tab-extensions').click();
    const skillCard = page.getByTestId('builtin-skill-agent-office-orchestration');
    await waitForVisibleText(skillCard, '内置 Skill 卡片');
    await page.getByTestId('skill-install-agent-office-orchestration').click();
    await waitForVisibleText(skillCard.getByText('已安装'), 'Skill 安装状态', 10_000);

    globalThis.console.log('stdio MCP 启动 → 健康探测 → 日志 → 停止 → 删除');
    await page.getByTestId('ecosystem-new-mcp').click();
    await page.getByTestId('mcp-name').fill('e2e-stdio');
    await page.getByTestId('mcp-transport').selectOption('stdio');
    await page.getByTestId('mcp-command').fill(pythonBin);
    await page.getByTestId('mcp-args').fill(`-u\n${mcpScript}`);
    await page.getByTestId('mcp-env').fill(`MCP_TEST_TOKEN=${mcpSecret}`);
    await page.getByTestId('mcp-submit').click();
    const stdioCard = page.locator('[data-testid^="mcp-card-"]').filter({ hasText: 'e2e-stdio' });
    await waitForVisibleText(stdioCard, 'stdio MCP 卡片', 10_000);
    const stdioId = (await stdioCard.getAttribute('data-testid'))?.replace('mcp-card-', '');
    assert.ok(stdioId, '未读取到 stdio MCP id');
    await waitForText(page.getByTestId(`mcp-runtime-${stdioId}`), '未启动', 'stdio MCP 初始状态');

    await page.getByTestId(`mcp-start-${stdioId}`).click();
    await waitForText(page.getByTestId(`mcp-runtime-${stdioId}`), '运行中', 'stdio MCP 启动状态');
    assert.equal(
      await page.getByTestId(`mcp-delete-${stdioId}`).isDisabled(),
      true,
      '运行中的 MCP 服务器不应允许直接删除'
    );
    await page.getByTestId(`mcp-test-${stdioId}`).click();
    await waitForText(
      page.getByTestId(`mcp-health-${stdioId}`),
      '进程运行正常',
      'stdio MCP 健康探测'
    );

    await page.getByTestId(`mcp-logs-toggle-${stdioId}`).click();
    await waitForText(
      page.getByTestId(`mcp-logs-${stdioId}`),
      'MCP_READY_MARKER',
      'stdio MCP 日志'
    );
    const logsText = await page.getByTestId(`mcp-logs-${stdioId}`).innerText();
    assert.match(logsText, /MCP_READY_MARKER/);
    assert.ok(!logsText.includes(mcpSecret), 'MCP 日志泄露了 env 明文密钥');
    assert.match(logsText, /\[redacted\]|\*\*\*/);
    await page.screenshot({
      path: path.join(artifactsDir, 'ecosystem-mcp-runtime-1440.png')
    });

    await page.getByTestId(`mcp-stop-${stdioId}`).click();
    await waitForText(page.getByTestId(`mcp-runtime-${stdioId}`), '已停止', 'stdio MCP 停止状态');
    const runtimeState = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/extensions/mcp-servers/${stdioId}/status`
    );
    assert.equal(runtimeState.status, 200, bridgeFailure('读取 MCP 运行状态', runtimeState));
    assert.equal(runtimeState.payload.status.processAlive, false);
    assert.equal(runtimeState.payload.status.stopProof.confirmed, true);

    await page.getByTestId(`mcp-delete-${stdioId}`).click();
    await page.getByTestId(`mcp-confirm-delete-${stdioId}`).click();
    await waitForVisibleText(page.getByTestId('mcp-empty'), 'stdio MCP 删除后的空态', 10_000);

    await page.getByTestId('ecosystem-new-mcp').click();
    await page.getByTestId('mcp-name').fill('e2e-mcp');
    await page.getByTestId('mcp-url').fill('https://mcp.example.test/mcp');
    await page.getByTestId('mcp-headers').fill('Authorization: Bearer super-secret-123');
    await page.getByTestId('mcp-env').fill('GITHUB_TOKEN=ghp_secret_value_123456');
    await page.getByTestId('mcp-submit').click();
    const mcpCard = page.locator('[data-testid^="mcp-card-"]').first();
    await waitForVisibleText(mcpCard, 'MCP 卡片', 10_000);
    const mcpText = await mcpCard.innerText();
    assert.match(mcpText, /e2e-mcp/);
    assert.match(mcpText, /Authorization/);
    assert.match(mcpText, /GITHUB_TOKEN/);
    assert.ok(!mcpText.includes('super-secret-123'), 'MCP 卡片泄露了 header 明文密钥');
    assert.ok(!mcpText.includes('ghp_secret_value_123456'), 'MCP 卡片泄露了 env 明文密钥');
    const mcpApi = await bridgeRequest(bridge.baseUrl, sessionToken, '/extensions/mcp-servers');
    assert.equal(mcpApi.status, 200, bridgeFailure('读取 MCP 列表', mcpApi));
    const apiJson = JSON.stringify(mcpApi.payload);
    assert.ok(
      !apiJson.includes('super-secret-123') && !apiJson.includes('ghp_secret_value_123456')
    );
    assert.equal(fs.statSync(path.join(stateDir, 'mcp-servers.json')).mode & 0o777, 0o600);
    await page.screenshot({ path: path.join(artifactsDir, 'ecosystem-extensions-1440.png') });

    const mcpId = (await mcpCard.getAttribute('data-testid'))?.replace('mcp-card-', '');
    assert.ok(mcpId, '未读取到 MCP id');
    await page.getByTestId(`mcp-delete-${mcpId}`).click();
    await page.getByTestId(`mcp-confirm-delete-${mcpId}`).click();
    await waitForVisibleText(page.getByTestId('mcp-empty'), 'MCP 删除后的空态', 10_000);

    globalThis.console.log('本地插件安装 → manifest 展示 → 停用/启用 → 卸载');
    await page.getByTestId('plugin-path').fill(pluginSource);
    await page.getByTestId('plugin-install-submit').click();
    const pluginCard = page.getByTestId('plugin-card-e2e-plugin');
    await waitForVisibleText(pluginCard, '本地插件卡片', 10_000);
    const pluginText = await pluginCard.innerText();
    assert.match(pluginText, /E2E 插件/);
    assert.match(pluginText, /真实 bridge 插件安装测试/);
    assert.match(pluginText, /main\.py/);
    assert.match(pluginText, /filesystem:read/);
    assert.match(pluginText, /skills\/demo\.md/);
    assert.equal(fs.statSync(path.join(stateDir, 'plugins', 'registry.json')).mode & 0o777, 0o600);
    await page.getByTestId('plugin-toggle-e2e-plugin').click();
    await waitForText(pluginCard, '已停用', '插件停用状态');
    await page.getByTestId('plugin-toggle-e2e-plugin').click();
    await waitForText(pluginCard, '已启用', '插件启用状态');
    await page.screenshot({
      path: path.join(artifactsDir, 'ecosystem-local-plugins-1440.png')
    });
    await page.getByTestId('plugin-uninstall-e2e-plugin').click();
    await page.getByTestId('plugin-confirm-uninstall-e2e-plugin').click();
    await waitForVisibleText(page.getByTestId('plugin-empty'), '插件卸载后的空态', 10_000);

    globalThis.console.log('验证 Agent 目录与 390px 布局');
    await page.getByTestId('ecosystem-tab-agents').click();
    await waitForVisibleText(page.locator('.ao-eco-panel h3'), 'Agent 能力目录标题');
    assert.match(await page.locator('.ao-eco-panel').innerText(), /本机 Agent 能力目录/);
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' && item.pathname === '/system/agent-catalog' && item.status === 200
      ),
      '页面未通过真实 bridge 读取 GET /system/agent-catalog'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' &&
          item.pathname === '/extensions/mcp-runtime' &&
          item.status === 200
      ),
      '页面未通过真实 bridge 读取 GET /extensions/mcp-runtime'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' && item.pathname === '/extensions/plugins' && item.status === 200
      ),
      '页面未通过真实 bridge 读取 GET /extensions/plugins'
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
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
      `390px 横向溢出：${JSON.stringify(layout)}`
    );
    assert.ok(
      layout.left >= -1 && layout.right <= layout.innerWidth + 1,
      `弹窗超出视口：${JSON.stringify(layout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'ecosystem-agents-390.png') });

    await page.getByTestId('ecosystem-tab-extensions').click();
    await page.waitForTimeout(300);
    const extensionsLayout = await page.evaluate(() => {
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
      extensionsLayout.scrollWidth <= extensionsLayout.innerWidth + 1,
      `390px 扩展页横向溢出：${JSON.stringify(extensionsLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'ecosystem-extensions-390.png') });

    await page.getByTestId('ecosystem-close').click();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 生态中心 E2E 通过：');
    globalThis.console.log('  - Header 更多菜单入口、自动化创建/立即运行/真实审计与 0600 状态');
    globalThis.console.log('  - 内置 Skill 安装、MCP 创建/密钥 *** 脱敏/删除与 0600 状态');
    globalThis.console.log(
      '  - stdio MCP 启动/运行状态/健康探测/脱敏日志/停止证明/运行中禁删，本地插件安装/启停/卸载'
    );
    globalThis.console.log('  - Agent 目录真实 GET /system/agent-catalog、390px 无溢出、零错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'ecosystem-failure.png');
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
    stopTrackedRunners(stateDir);
    try {
      const runtimeState = JSON.parse(
        fs.readFileSync(path.join(stateDir, 'mcp-runtime', 'state.json'), 'utf8')
      );
      for (const row of Object.values(runtimeState.servers || {})) {
        const pgid = Number(row?.pgid || row?.pid || 0);
        if (pgid > 0) {
          try {
            globalThis.process.kill(-pgid, 'SIGTERM');
          } catch {
            // already gone
          }
        }
      }
    } catch {
      // no runtime state written
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  globalThis.console.error(
    `真实 bridge 生态中心 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
