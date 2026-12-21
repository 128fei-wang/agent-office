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

async function waitForApi(check, label, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => globalThis.setTimeout(resolve, 200));
  }
  throw new Error(`${label} 超时：${JSON.stringify(last)}`);
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 工作流 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-workflows-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-workflows-e2e-shots-'));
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
    AO_WORKFLOWS_AUTOTICK: '1',
    AO_WORKFLOWS_TICK_INTERVAL: '0.05'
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

    globalThis.console.log('打开 Header 更多菜单 → 工作流');
    await page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true })
      .click();
    const menu = page.getByRole('menu', { name: '更多操作' });
    await menu.getByTestId('open-workflows').click();
    const panel = page.getByTestId('workflows-panel');
    await panel.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForVisibleText(page.getByTestId('workflow-create-toggle'), '新建工作流按钮');

    globalThis.console.log('创建带人工审批节点的ask工作流并从 UI 启动');
    await page.getByTestId('workflow-create-toggle').click();
    await page.getByTestId('workflow-create-name').fill('E2E 审批工作流');
    await page.getByTestId('workflow-create-workspace').fill(repoDir);
    await page.getByTestId('workflow-create-steps').fill(
      JSON.stringify([
        {
          id: 'approve',
          type: 'ask',
          question: '批准本次发布？',
          options: ['批准', '拒绝'],
          requiredReason: true
        },
        {
          id: 'run',
          type: 'code',
          argv: [
            pythonBin,
            '-B',
            '-c',
            "import sys; print('approved:' + sys.argv[1])",
            '{{steps.approve.answer}}'
          ]
        }
      ])
    );
    await page.getByTestId('workflow-create-submit').click();
    await waitForText(page.getByTestId('workflows-notice'), '已创建', '创建成功提示');

    const definitions = await bridgeRequest(bridge.baseUrl, sessionToken, '/workflows');
    assert.equal(definitions.status, 200, bridgeFailure('读取工作流定义', definitions));
    const approvalWorkflow = (definitions.payload.workflows || []).find(
      (row) => row.name === 'E2E 审批工作流'
    );
    assert.ok(approvalWorkflow?.id, '未找到创建的工作流定义');
    await waitForVisibleText(
      page.getByTestId(`workflow-definition-${approvalWorkflow.id}`),
      '工作流定义卡片',
      10_000
    );

    await page.getByTestId(`start-workflow-${approvalWorkflow.id}`).click();
    const startedRun = await waitForApi(async () => {
      const result = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/workflows/runs?workflowId=${encodeURIComponent(approvalWorkflow.id)}`
      );
      if (result.status !== 200) return null;
      return (result.payload.runs || [])[0] || null;
    }, '创建工作流运行');
    const runId = startedRun.id;
    const runCard = page.getByTestId(`workflow-run-${runId}`);
    await waitForVisibleText(runCard, '运行记录卡片', 10_000);
    await waitForText(runCard, '等待回答', '运行进入等待回答');

    const waiting = await waitForApi(async () => {
      const result = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/workflows/runs/${encodeURIComponent(runId)}`
      );
      if (result.status !== 200) return null;
      return result.payload.run?.status === 'waiting_ask' ? result.payload.run : null;
    }, '运行进入 waiting_ask');
    assert.equal(waiting.currentStepId, 'approve');

    const asksResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/workflows/asks');
    assert.equal(asksResult.status, 200, bridgeFailure('读取待回答工作流审批', asksResult));
    const ask = (asksResult.payload.asks || []).find((row) => row.runId === runId);
    assert.ok(ask?.id, '未找到待回答的工作流审批');
    assert.match(ask.question, /批准本次发布？/);

    globalThis.console.log('在 Needs You 收件箱中完成工作流审批');
    await page.getByTestId('workflows-close').click();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
    await page.getByTestId('open-needsyou').click();
    await page.getByTestId('needsyou-modal').waitFor({ state: 'visible', timeout: 10_000 });
    await waitForVisibleText(page.getByTestId('needsyou-workflow-asks'), 'Needs You 工作流审批区');
    const askItem = page.getByTestId(`needsyou-workflow-ask-${ask.id}`);
    await waitForText(askItem, '批准本次发布？', 'Needs You 审批问题');
    await page.getByTestId(`needsyou-workflow-option-${ask.id}-批准`).click();
    await page.getByTestId(`needsyou-workflow-reason-${ask.id}`).fill('E2E 审批通过');
    await page.getByTestId(`needsyou-workflow-submit-${ask.id}`).click();
    await askItem.waitFor({ state: 'detached', timeout: 10_000 });
    await page.getByTestId('needsyou-close').click();
    await page.getByTestId('needsyou-modal').waitFor({ state: 'hidden', timeout: 5_000 });
    await page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '更多操作', exact: true })
      .click();
    await page.getByRole('menu', { name: '更多操作' }).getByTestId('open-workflows').click();
    await panel.waitFor({ state: 'visible', timeout: 10_000 });

    globalThis.console.log('验证审批回答回写结果');
    const completed = await waitForApi(async () => {
      const result = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/workflows/runs/${encodeURIComponent(runId)}`
      );
      if (result.status !== 200) return null;
      return result.payload.run?.status === 'succeeded' ? result.payload.run : null;
    }, '运行成功');
    const states = Object.fromEntries((completed.stepStates || []).map((row) => [row.stepId, row]));
    assert.equal(states.approve.status, 'succeeded');
    assert.equal(states.approve.output, '批准');
    assert.equal(states.run.status, 'succeeded');
    assert.ok(
      String(states.run.output || '').includes('approved:批准'),
      `运行输出未回写审批结果：${states.run.output}`
    );
    await waitForText(runCard, '已完成', '运行卡片显示已完成');
    await page.screenshot({ path: path.join(artifactsDir, 'workflows-approved-1440.png') });

    globalThis.console.log('创建失败工作流并从运行记录重试');
    await page.getByTestId('workflow-create-toggle').click();
    await page.getByTestId('workflow-create-name').fill('E2E 失败工作流');
    await page.getByTestId('workflow-create-workspace').fill(repoDir);
    await page.getByTestId('workflow-create-steps').fill(
      JSON.stringify([
        {
          id: 'fail',
          type: 'code',
          argv: [pythonBin, '-B', '-c', "import sys; sys.stderr.write('boom-e2e'); sys.exit(3)"]
        }
      ])
    );
    await page.getByTestId('workflow-create-submit').click();
    await waitForText(page.getByTestId('workflows-notice'), '已创建', '失败工作流创建提示');
    const definitionsAfter = await bridgeRequest(bridge.baseUrl, sessionToken, '/workflows');
    const failingWorkflow = (definitionsAfter.payload.workflows || []).find(
      (row) => row.name === 'E2E 失败工作流'
    );
    assert.ok(failingWorkflow?.id, '未找到失败工作流定义');
    await page.getByTestId(`start-workflow-${failingWorkflow.id}`).click();
    const failedRun = await waitForApi(async () => {
      const listed = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/workflows/runs?workflowId=${encodeURIComponent(failingWorkflow.id)}`
      );
      if (listed.status !== 200) return null;
      const first = (listed.payload.runs || [])[0];
      return first?.status === 'failed' ? first : null;
    }, '运行失败');
    const failedCard = page.getByTestId(`workflow-run-${failedRun.id}`);
    await waitForText(failedCard, '失败', '失败运行卡片');
    await waitForText(
      page.getByTestId(`workflow-run-step-error-${failedRun.id}-fail`),
      'boom-e2e',
      '步骤错误信息'
    );

    await page.getByTestId(`retry-workflow-run-${failedRun.id}`).click();
    await waitForText(page.getByTestId('workflows-notice'), '已创建重试运行', '重试创建提示');
    const retriedRun = await waitForApi(async () => {
      const listed = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/workflows/runs?workflowId=${encodeURIComponent(failingWorkflow.id)}`
      );
      if (listed.status !== 200) return null;
      return (listed.payload.runs || []).find((row) => row.retryOf === failedRun.id) || null;
    }, '重试运行记录');
    assert.equal(retriedRun.trigger?.type, 'retry');
    assert.equal(retriedRun.retriedFromStatus, 'failed');
    const retryCard = page.getByTestId(`workflow-run-${retriedRun.id}`);
    await waitForVisibleText(retryCard, '重试运行卡片', 10_000);
    await waitForText(retryCard, '重试运行', '重试触发标签');
    assert.match(await retryCard.innerText(), new RegExp(failedRun.id));
    await page.screenshot({ path: path.join(artifactsDir, 'workflows-retry-1440.png') });

    globalThis.console.log('验证 390px 布局与真实 bridge 调用');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const layout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="workflows-panel"]');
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
      `390px 工作流面板横向溢出：${JSON.stringify(layout)}`
    );
    assert.ok(
      layout.left >= -1 && layout.right <= layout.innerWidth + 1,
      `工作流弹窗超出视口：${JSON.stringify(layout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'workflows-390.png') });

    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          /^\/workflows\/runs\/[^/]+\/ask\/approve\/resolve$/.test(item.pathname) &&
          item.status === 200
      ),
      'Needs You 收件箱未通过真实 bridge 提交工作流审批'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          /^\/workflows\/runs\/[^/]+\/retry$/.test(item.pathname) &&
          item.status === 201
      ),
      '运行记录未通过真实 bridge 发起重试'
    );
    const workflowsState = path.join(stateDir, 'workflows.json');
    assert.equal(fs.statSync(workflowsState).mode & 0o777, 0o600);

    await page.getByTestId('workflows-close').click();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 工作流 E2E 通过：');
    globalThis.console.log('  - UI 创建带 ask 节点的工作流并启动 → 运行进入等待回答');
    globalThis.console.log(
      '  - Needs You 收件箱展示并提交工作流审批 → 回答回写结果、代码步骤引用批准值成功'
    );
    globalThis.console.log('  - 失败运行显示步骤错误 → UI 重试生成关联新运行（重试自原运行）');
    globalThis.console.log('  - 390px 无溢出、workflows.json 0600、零控制台/页面错误');
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'workflows-failure.png');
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
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  globalThis.console.error(
    `真实 bridge 工作流 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
