import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { URL } from 'node:url';
import fs from 'node:fs';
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
  runBuild,
  startBridge,
  startServe,
  stopProcess,
  stopTrackedRunners,
  waitForSelectedRun,
  waitForVisibleText
} from './real-bridge-harness.mjs';

const SAMPLE_CLAUDE = [
  '{"type":"user","uuid":"u1","parentUuid":null,"timestamp":"2026-12-17T14:05:00.000Z","sessionId":"sess-timeline-e2e","cwd":"/home/user/my-app","isSidechain":false,"message":{"role":"user","content":"时间线 E2E：登录后回到原来的页面。","origin":{"kind":"human"}}}',
  '{"type":"assistant","uuid":"a1","parentUuid":"u1","timestamp":"2026-12-17T14:12:03.000Z","sessionId":"sess-timeline-e2e","cwd":"/home/user/my-app","isSidechain":false,"message":{"role":"assistant","content":[{"type":"text","text":"已在 redirect.ts 保存 returnTo。"},{"type":"tool_use","name":"Edit","input":{"file_path":"src/auth/redirect.ts","diff":"+24 -3"}}]}}',
  '{"type":"assistant","uuid":"s1","parentUuid":"a1","timestamp":"2026-12-17T14:33:10.000Z","sessionId":"sess-timeline-e2e","isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"子会话：补登录回退单测。"}]}}'
].join('\n');

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 时间线 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-timeline-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-timeline-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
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
    globalThis.console.log(`启动临时真实 bridge：${bridgeUrl}`);
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    globalThis.console.log(`启动 serve.py：${serverUrl}`);
    server = await startServe({ port: servePort, env: serveEnv });

    const objective = `时间线 E2E 运行 ${Date.now().toString(36)}`;
    const runResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
      method: 'POST',
      body: {
        objective,
        workspaceId: 'ws-timeline-e2e',
        coordinatorCmd: 'true',
        coordinatorAgent: 'noop',
        workerCmd: 'printf worker'
      }
    });
    assert.equal(runResult.status, 201, bridgeFailure('创建时间线 E2E 运行', runResult));
    const runId = runResult.payload.run?.id;
    assert.ok(runId, '创建运行未返回 runId');

    let broker = await bridgeRequest(bridge.baseUrl, sessionToken, '/timeline/broker/outbound', {
      method: 'POST',
      body: {
        sessionId: 'sess-broker-e2e',
        receipt: {
          messageId: 'msg-1',
          from: 'claude',
          target: 'codex',
          body: '时间线 E2E 外发消息',
          ts: 1000
        }
      }
    });
    assert.equal(broker.status, 200, bridgeFailure('broker outbound', broker));
    broker = await bridgeRequest(bridge.baseUrl, sessionToken, '/timeline/broker/reply', {
      method: 'POST',
      body: {
        sessionId: 'sess-broker-e2e',
        receipt: { messageId: 'msg-1', from: 'codex', body: '时间线 E2E 回复', ts: 61000 }
      }
    });
    assert.equal(broker.status, 200, bridgeFailure('broker reply', broker));
    assert.equal(broker.payload.result?.durationSec, 60);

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
    await waitForVisibleText(
      page.getByTestId('workspace-sidebar').getByText(objective, { exact: false }),
      '真实种子运行'
    );
    await waitForSelectedRun(page, runId);

    globalThis.console.log('打开 Header 更多菜单 → 协作时间线');
    await page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true })
      .click();
    const menu = page.getByRole('menu', { name: '更多操作' });
    const timelineEntry = menu.getByTestId('open-timeline');
    await waitForVisibleText(timelineEntry, '更多菜单中的协作时间线入口');
    await timelineEntry.click();
    const panel = page.getByTestId('timeline-panel');
    await panel.waitFor({ state: 'visible', timeout: 10_000 });

    globalThis.console.log('验证当前运行时间线');
    const objectiveNode = page.getByTestId('timeline-node-run-objective');
    await waitForVisibleText(objectiveNode, '当前运行时间线节点');
    assert.match(await objectiveNode.innerText(), new RegExp(objective.slice(0, 8)));
    assert.match(await page.getByTestId('timeline-summary').innerText(), /事件\s*1/);
    assert.ok(
      observed.some(
        (entry) =>
          entry.method === 'GET' &&
          entry.pathname === `/timeline/runs/${runId}` &&
          entry.status === 200
      ),
      '页面未通过真实 bridge 加载 GET /timeline/runs/<runId>'
    );

    globalThis.console.log('切换到 broker 会话并验证回复区间/时长/层级');
    await page.getByTestId('timeline-source-sess-broker-e2e').click();
    const brokerNode = page.getByTestId('timeline-node-msg-1');
    await waitForVisibleText(brokerNode, 'broker 会话节点');
    const brokerText = await brokerNode.innerText();
    assert.match(brokerText, /已回复/);
    assert.match(brokerText, /1 分钟/);
    assert.match(await page.getByTestId('timeline-summary').innerText(), /已回复\s*1/);
    await page.waitForFunction(
      () => {
        const bar = globalThis.document.querySelector(
          '[data-testid="timeline-node-msg-1"] .ao-tl-track-bar'
        );
        return Boolean(bar && Number.parseFloat(globalThis.getComputedStyle(bar).width) > 0);
      },
      null,
      { timeout: 5000 }
    );
    assert.ok(
      (await page.locator('.ao-tl-row[data-depth="1"]').count()) >= 1,
      '回复节点应以子层级缩进展示'
    );
    assert.ok((await page.locator('.ao-tl-ribbon-dot').count()) >= 2, '时间概览应显示事件圆点');

    globalThis.console.log('验证事件详情检查器与对话记录抽屉');
    await brokerNode.locator('.ao-tl-card').click();
    const inspector = page.getByTestId('timeline-inspector');
    await waitForVisibleText(inspector, '事件详情检查器');
    assert.match(await inspector.innerText(), /时间线 E2E 外发消息/);
    assert.match(await inspector.innerText(), /已回复，用时 1 分钟/);
    assert.match(await inspector.innerText(), /msg-1/);
    assert.match(await inspector.innerText(), /replied/);
    assert.match(await inspector.innerText(), /1 分钟/);
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(artifactsDir, 'timeline-inspector-1440.png') });
    await page.getByTestId('timeline-inspector-close').click();
    await inspector.waitFor({ state: 'hidden', timeout: 5000 });
    await page.getByTestId('timeline-chat-toggle').click();
    const chatItem = page.getByTestId('timeline-chat-msg-1');
    await waitForVisibleText(chatItem, '对话记录条目');
    await chatItem.click();
    assert.ok((await brokerNode.getAttribute('class'))?.includes('is-selected'));
    await page.getByTestId('timeline-chat-toggle').click();
    await inspector.waitFor({ state: 'hidden', timeout: 5000 });

    await page.getByTestId('timeline-filter-failed').click();
    await waitForVisibleText(page.getByTestId('timeline-empty-filter'), '失败筛选空态');
    await page.getByTestId('timeline-filter-all').click();
    await waitForVisibleText(brokerNode, '恢复全部筛选');

    globalThis.console.log('通过 UI 导入 JSONL 并验证持久化');
    await page.getByTestId('timeline-file-input').setInputFiles({
      name: 'login.jsonl',
      mimeType: 'application/json',
      buffer: Buffer.from(SAMPLE_CLAUDE, 'utf8')
    });
    await waitForVisibleText(page.getByTestId('timeline-node-u1'), '导入后的首节点', 10_000);
    await waitForVisibleText(page.getByTestId('timeline-notice'), '导入成功提示');
    assert.match(await page.getByTestId('timeline-notice').innerText(), /已导入 3 条节点/);
    assert.match(await panel.innerText(), /login\.jsonl/);
    assert.equal(
      await page.getByTestId('timeline-source-sess-timeline-e2e').getAttribute('aria-pressed'),
      'true'
    );
    assert.ok(
      await page
        .getByTestId('timeline-node-a1')
        .innerText()
        .then((text) => text.includes('Edit')),
      '导入节点未展示工具动作'
    );
    const listed = await bridgeRequest(bridge.baseUrl, sessionToken, '/timeline/sessions');
    assert.equal(listed.status, 200, bridgeFailure('读取时间线会话列表', listed));
    assert.ok(
      (listed.payload.sessions || []).some((row) => row.id === 'sess-timeline-e2e'),
      '导入会话未持久化到 bridge'
    );
    const storedMode = fs.statSync(path.join(stateDir, 'timeline.json')).mode & 0o777;
    assert.equal(storedMode, 0o600, 'timeline.json 权限不是 0600');
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(artifactsDir, 'timeline-imported-1440.png') });

    globalThis.console.log('验证示例与切回当前运行');
    await page.getByTestId('timeline-demo').click();
    await waitForVisibleText(page.getByTestId('timeline-node-n1'), '示例数据节点');
    const demoReplied = await page.getByTestId('timeline-node-n4').innerText();
    assert.match(demoReplied, /已回复/);
    assert.match(demoReplied, /6 分钟/);
    assert.match(await page.getByTestId('timeline-node-n6').innerText(), /没有送达/);
    await page.getByTestId('timeline-source-__run__').click();
    await waitForVisibleText(objectiveNode, '切回当前运行时间线');
    assert.ok(
      observed.some(
        (entry) =>
          entry.method === 'GET' && entry.pathname === '/timeline/sessions' && entry.status === 200
      ),
      '页面未通过真实 bridge 读取 GET /timeline/sessions'
    );

    globalThis.console.log('验证 390px 响应式布局');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const layout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="timeline-panel"]');
      const rect = dialog ? dialog.getBoundingClientRect() : null;
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        dialogLeft: rect ? rect.left : -1,
        dialogRight: rect ? rect.right : -1
      };
    });
    assert.ok(
      layout.scrollWidth <= layout.innerWidth + 1,
      `390px 页面横向溢出：${JSON.stringify(layout)}`
    );
    assert.ok(
      layout.dialogLeft >= -1 && layout.dialogRight <= layout.innerWidth + 1,
      `390px 时间线弹窗超出视口：${JSON.stringify(layout)}`
    );
    assert.equal(
      await page.locator('.ao-tl-source').first().isVisible(),
      true,
      '390px 应显示横向回放源'
    );
    assert.equal(
      await page.locator('.ao-tl-board-head').isVisible(),
      true,
      '390px 应显示时间轴表头'
    );
    assert.equal(
      await page.locator('.ao-tl-board-foot').isVisible(),
      false,
      '390px 应隐藏底部图例'
    );
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(artifactsDir, 'timeline-390.png') });

    await page.getByTestId('timeline-close').click();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 协作时间线 E2E 通过：');
    globalThis.console.log('  - Header 更多菜单入口、当前运行 GET /timeline/runs/<runId> 时间线');
    globalThis.console.log(
      '  - broker 回执状态机（已回复 1 分钟、行内耗时区间条、因果层级缩进、详情检查器与对话抽屉）'
    );
    globalThis.console.log('  - UI 导入 JSONL 持久化 0600 timeline.json、工具动作与示例切换');
    globalThis.console.log('  - 390px 无横向溢出、侧栏隐藏、关闭与零控制台/页面错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'real-bridge-timeline-failure.png');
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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  globalThis.console.error(
    `真实 bridge 时间线 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
