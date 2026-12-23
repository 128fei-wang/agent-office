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
  delay,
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
  waitForBridgeResponse,
  waitForVisibleText,
  writeExecutable
} from './real-bridge-harness.mjs';

const PR_URL = 'https://github.com/example/agent-office/pull/42';
const TASK_TITLE = 'T98-5 返工 E2E 任务';
const TASK_SPEC = '实现 src/a.js：解析输入并补充空输入边界测试。';
const MANUAL_TASK_TITLE = 'T98-5 手动返工 E2E 任务';
const MANUAL_TASK_SPEC = '实现 src/a.js（手动发回返工验证）。';
const EXPECTED_FILE = 'src/a.js';
const EXPECTED_FINDING = '[major] src/a.js:3 请补充空输入测试';

const REVIEW_CONTENT =
  '```json\n' +
  '{"verdict":"request_changes","summary":"缺少边界测试","findings":[{"severity":"major","file":"src/a.js","line":3,"body":"请补充空输入测试"}]}\n' +
  '```';

const FAKE_CODEX = `#!/usr/bin/env python3
import os, pathlib, sys

if "--version" in sys.argv[1:]:
    print("fake-codex-rework 1.0")
    raise SystemExit(0)

prompt = os.environ.get("AGENT_OFFICE_PROMPT", "")
run_id = os.environ.get("AGENT_OFFICE_RUN_ID") or "unknown"
worktree = pathlib.Path(os.environ.get("AGENT_OFFICE_WORKTREE") or os.getcwd())
(worktree / "src").mkdir(parents=True, exist_ok=True)
target = worktree / "src" / "a.js"
if not target.exists():
    target.write_text(
        "export function parseInput(value) {\\n"
        "  if (value === null || value === undefined) return null;\\n"
        "  return String(value).trim();\\n"
        "}\\n",
        encoding="utf-8",
    )
log = worktree / "rework-log.txt"
with log.open("a", encoding="utf-8") as handle:
    kind = "pr_watch" if "PR 看护触发返工" in prompt else "other"
    handle.write("run=" + run_id + " kind=" + kind + "\\n")
print("fake rework worker done: " + run_id, flush=True)
`;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\"'\"'")}'`;
}

function buildFakeGh({ counterFile, callsFile }) {
  return `#!/usr/bin/env python3
import json, sys

counter_file = ${JSON.stringify(counterFile)}
calls_file = ${JSON.stringify(callsFile)}

args = sys.argv[1:]
try:
    with open(calls_file, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(args, ensure_ascii=False) + "\\n")
except OSError:
    pass

if len(args) >= 2 and args[0] == "pr" and args[1] == "view":
    number = 1
    try:
        with open(counter_file, "r", encoding="utf-8") as handle:
            number = int((handle.read().strip() or "0")) + 1
    except (OSError, ValueError):
        number = 1
    try:
        with open(counter_file, "w", encoding="utf-8") as handle:
            handle.write(str(number))
    except OSError:
        pass
    payload = {
        "state": "OPEN",
        "mergeable": "MERGEABLE",
        "mergeStateStatus": "CLEAN",
        "reviewDecision": "REVIEW_REQUIRED",
        "statusCheckRollup": [
            {
                "name": "ci-fail-%d" % number,
                "status": "COMPLETED",
                "conclusion": "FAILURE",
            }
        ],
        "comments": [],
        "reviews": [],
        "headRefName": "ao/rework-e2e",
    }
    print(json.dumps(payload, ensure_ascii=False))
    raise SystemExit(0)

print("fake gh unsupported invocation: " + " ".join(args), file=sys.stderr)
raise SystemExit(2)
`;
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
      const probe = text.includes('Return the single word OK.');
      const content = probe ? 'OK' : REVIEW_CONTENT;
      const promptTokens = Math.max(16, Math.min(4000, Math.ceil(text.length / 4)));
      const payload = JSON.stringify({
        id: 'chatcmpl-rework-e2e',
        object: 'chat.completion',
        model: body.model || 'mock-model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content },
            finish_reason: 'stop'
          }
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: 42,
          total_tokens: promptTokens + 42
        }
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

function readGhCalls(file) {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8');
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitForText(locator, text, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last = '';
  while (Date.now() < deadline) {
    last = await locator.innerText().catch(() => '');
    if (last.includes(text)) return;
    await delay(120);
  }
  throw new Error(`等待文本「${text}」超时（${label}）；当前内容：${last.slice(0, 400)}`);
}

async function waitForDeliveryCardReady(page, timeout = 20_000) {
  await page.waitForFunction(
    () => {
      const card = globalThis.document.querySelector('[data-testid="delivery-card"]');
      return Boolean(card && card.getAttribute('data-state') === 'ready');
    },
    null,
    { timeout }
  );
}

async function assertNoReadOnly(page, label, selectors = {}) {
  const layout = await page.evaluate((wanted) => {
    const doc = globalThis.document;
    const rectOf = (selector) => {
      const node = selector ? doc.querySelector(selector) : null;
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth
      };
    };
    return {
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: doc.documentElement.scrollWidth,
      card: rectOf(wanted.card || ''),
      dialog: rectOf(wanted.dialog || '')
    };
  }, selectors);
  assert.ok(
    layout.scrollWidth <= layout.innerWidth + 1,
    `${label}横向溢出：${JSON.stringify(layout)}`
  );
  const card = layout.card;
  if (card) {
    assert.ok(
      card.scrollWidth <= card.clientWidth + 1,
      `${label} card 内部横向溢出：${JSON.stringify(card)}`
    );
  }
  for (const key of ['card', 'dialog']) {
    const rect = layout[key];
    if (!rect) continue;
    assert.ok(
      rect.left >= -1 && rect.right <= layout.innerWidth + 1,
      `${label} ${key} 超出视口：${JSON.stringify(rect)}`
    );
  }
  return layout;
}

async function main() {
  const chrome = findChromium();
  if (!chrome) {
    globalThis.console.log(
      'SKIP 真实 bridge 返工 E2E：未找到可执行的 Chromium/chrome-headless-shell。'
    );
    return;
  }
  runBuild();

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-rework-e2e-'));
  const stateDir = path.join(tempRoot, 'state');
  const binDir = path.join(tempRoot, 'bin');
  const repoDir = path.join(tempRoot, 'repo');
  const providersFile = path.join(tempRoot, 'providers.empty.json');
  const ghCounterFile = path.join(tempRoot, 'gh-counter.txt');
  const ghCallsFile = path.join(tempRoot, 'gh-calls.log');
  const ghConfigDir = path.join(tempRoot, 'gh-config');
  const artifactsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-rework-e2e-shots-'));
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateDir, 0o700);
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(ghConfigDir, { recursive: true, mode: 0o700 });
  const codexBin = path.join(binDir, 'codex');
  const ghBin = path.join(binDir, 'gh');
  writeExecutable(codexBin, FAKE_CODEX);
  writeExecutable(ghBin, buildFakeGh({ counterFile: ghCounterFile, callsFile: ghCallsFile }));
  fs.writeFileSync(providersFile, '{}\n', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(providersFile, 0o600);
  fs.writeFileSync(ghCounterFile, '0', { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(ghCounterFile, 0o600);
  makeGitRepo(repoDir);

  const sessionToken = randomBytes(32).toString('hex');
  const tokenFile = path.join(stateDir, 'browser-session.token');
  fs.writeFileSync(tokenFile, `${sessionToken}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tokenFile, 0o600);

  const baseEnv = isolatedEnv(tempRoot, binDir);
  const [bridgePort, servePort, externalAgentsPort] = await Promise.all([
    findFreePort(),
    findServeOriginPort(),
    findFreePort()
  ]);
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;
  const serverUrl = `http://127.0.0.1:${servePort}/`;
  const bridgeEnv = {
    ...baseEnv,
    BRIDGE_STATE_DIR: stateDir,
    BRIDGE_STATE: path.join(stateDir, 'bridge-state.json'),
    BRIDGE_PROVIDERS: providersFile,
    AGENT_OFFICE_UPDATE_API: 'http://127.0.0.1:1/disabled',
    AO_PR_WATCH_AUTOPOLL: '0',
    AO_EXTERNAL_AGENTS_PORT: String(externalAgentsPort),
    GH_CONFIG_DIR: ghConfigDir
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
  const pageErrors = [];
  const consoleErrors = [];
  const observed = [];

  globalThis.console.log(`返工 E2E 截图目录：${artifactsDir}`);

  try {
    mockProvider = await startMockProvider();
    bridge = await startBridge({ port: bridgePort, env: bridgeEnv });
    server = await startServe({ port: servePort, env: serveEnv });

    globalThis.console.log('1/9 配置本地 mock Provider（openai / workbuddy）');
    const providerBody = {
      baseUrl: `${mockProvider.url}/v1`,
      apiKey: 'sk-e2e-rework-key',
      model: 'mock-model'
    };
    for (const providerId of ['openai', 'workbuddy']) {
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
      '配置 Provider 时未向本地 mock Provider 发起探测请求'
    );

    const workspaceResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/code/workspaces', {
      method: 'POST',
      body: { path: repoDir, name: 'T98-5 返工 E2E 仓库' }
    });
    assert.equal(workspaceResult.status, 201, bridgeFailure('创建临时工作区', workspaceResult));
    const workspaceId = workspaceResult.payload.workspace?.id;
    assert.ok(workspaceId, '创建临时工作区未返回 workspaceId');

    globalThis.console.log('2/9 创建协调者 Run（auto）并派发初始 Worker（fake Agent 写 diff）');
    const workerCmd = `${shellQuote(codexBin)} exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"`;
    const runResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/orchestration/runs', {
      method: 'POST',
      body: {
        objective: 'T98-5 自动返工 E2E 运行',
        workspaceId,
        coordinatorCmd: 'true',
        coordinatorAgent: 't98-rework-coordinator',
        agentCmd: workerCmd,
        agentName: 't98-rework-worker',
        permissionMode: 'auto-edits',
        concurrency: 2
      }
    });
    assert.equal(runResult.status, 201, bridgeFailure('创建返工协调者运行', runResult));
    const orchestrationRunId = runResult.payload.run?.id;
    assert.ok(orchestrationRunId, '创建运行未返回 run.id');
    const coordinatorRun = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}/transcript`,
      (payload) =>
        payload.run &&
        payload.run.mode === 'coordinator' &&
        payload.run.auto === true &&
        payload.run.coordinatorStatus === 'idle' &&
        Number(payload.run.coordinatorTurns || 0) >= 1
          ? payload.run
          : null,
      '协调者运行就绪（auto=true）',
      30_000
    );
    assert.equal(coordinatorRun.status, 'running', '协调者运行状态不是 running');

    async function dispatchWorker(title, spec) {
      const taskResult = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}/tasks`,
        { method: 'POST', body: { title, spec } }
      );
      assert.equal(taskResult.status, 201, bridgeFailure(`创建任务 ${title}`, taskResult));
      const taskId = taskResult.payload.task?.id;
      assert.ok(taskId, `${title} 未返回 task.id`);
      const dispatchResult = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/tasks/${encodeURIComponent(taskId)}/dispatch`,
        { method: 'POST', body: {} }
      );
      assert.equal(dispatchResult.status, 201, bridgeFailure(`派发任务 ${title}`, dispatchResult));
      const dispatchId = dispatchResult.payload.dispatch?.id;
      assert.ok(dispatchId, `${title} 未返回 dispatch.id`);
      const completedDispatch = await waitForBridgeJson(
        bridge.baseUrl,
        sessionToken,
        `/orchestration/runs/${encodeURIComponent(orchestrationRunId)}/transcript`,
        (payload) =>
          (payload.dispatches || []).find(
            (row) => row.id === dispatchId && row.status === 'completed'
          ) || null,
        `${title} Worker 完成`,
        60_000
      );
      const codeRunId = String(completedDispatch.codeRunId || '');
      assert.ok(codeRunId, `${title} dispatch 未关联 codeRunId`);
      const codeRun = await waitForBridgeJson(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(codeRunId)}`,
        (payload) =>
          payload.run &&
          payload.run.id === codeRunId &&
          payload.run.status === 'waiting_approval' &&
          payload.run.exitCode === 0
            ? payload.run
            : null,
        `${title} Code Run 待验收`,
        30_000
      );
      assert.ok(codeRun.branch, `${title} Code Run 缺少 branch`);
      assert.ok(codeRun.worktree, `${title} Code Run 缺少 worktree`);
      return { taskId, dispatchId, codeRunId, codeRun };
    }

    const rootTask = await dispatchWorker(TASK_TITLE, TASK_SPEC);
    assert.deepEqual(
      fs.readdirSync(repoDir).includes('src'),
      false,
      '初始 Worker 不应修改主仓库工作区'
    );
    const rootRun = rootTask.codeRun;
    const rootDiff = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(rootTask.codeRunId)}/diff?scope=turn`,
      (payload) => (String(payload.diff || '').includes('parseInput') ? payload : null),
      '初始 Worker 产生真实 turn diff',
      20_000
    );
    assert.ok(String(rootDiff.diff).includes(EXPECTED_FILE), `初始 diff 缺少 ${EXPECTED_FILE}`);
    const initialDelivery = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/extensions/workbench/delivery?codeRunId=${encodeURIComponent(rootTask.codeRunId)}`,
      (payload) =>
        payload.ok &&
        payload.delivery &&
        payload.delivery.target?.codeRunId === rootTask.codeRunId &&
        payload.delivery.rework
          ? payload.delivery
          : null,
      '初始交付卡',
      20_000
    );
    assert.equal(initialDelivery.rework.attempts, 0, '初始返工计数应为 0');
    assert.ok(
      initialDelivery.diff.filesChanged >= 1 && initialDelivery.diff.files.includes(EXPECTED_FILE),
      `初始交付卡缺少 ${EXPECTED_FILE} 改动：${JSON.stringify(initialDelivery.diff)}`
    );

    globalThis.console.log('3/9 打开工作树看板与交付卡，点击 AI 审阅验证 verdict');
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

    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await waitForVisibleText(page.getByTestId('workspace-shell'), '工作区壳层');
    await page.getByTestId('nav-worktrees').click();
    const board = page.getByTestId('worktree-board');
    await board.waitFor({ state: 'visible', timeout: 20_000 });
    const rootDeliveryButton = page.getByTestId(`worktree-card-delivery-${rootTask.codeRunId}`);
    await rootDeliveryButton.waitFor({ state: 'visible', timeout: 20_000 });
    await rootDeliveryButton.click();
    const deliveryModal = page.getByTestId('worktree-delivery-modal');
    await deliveryModal.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForDeliveryCardReady(page);
    await waitForText(page.getByTestId('delivery-title'), TASK_TITLE, '交付卡标题', 10_000);
    assert.equal(
      await page.getByTestId('delivery-request-rework').isEnabled(),
      true,
      '未熔断的交付卡「发回返工」应可用'
    );
    assert.equal(
      (await page.getByTestId('delivery-rework-count').innerText()).trim(),
      '返工 0/3',
      '初始返工进度应为 0/3'
    );

    const reviewResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      '/extensions/workbench/review',
      40_000
    );
    await page.getByTestId('delivery-ai-review').click();
    const reviewResponse = await reviewResponsePromise;
    assert.equal(reviewResponse.status(), 200, `AI 审阅请求失败：HTTP ${reviewResponse.status()}`);
    const reviewPayload = await reviewResponse.json();
    assert.equal(reviewPayload.ok, true, 'AI 审阅响应 ok 非 true');
    assert.equal(
      reviewPayload.verdict?.verdict,
      'request_changes',
      'AI 审阅 verdict 不是 request_changes'
    );
    assert.equal(reviewPayload.verdict?.summary, '缺少边界测试');
    assert.equal(reviewPayload.verdict?.findings?.length, 1);

    const verdictCard = page.getByTestId('delivery-verdict');
    await verdictCard.first().waitFor({ state: 'visible', timeout: 20_000 });
    await waitForDeliveryCardReady(page);
    assert.equal(
      (await page.getByTestId('delivery-verdict-badge').first().innerText()).trim(),
      '需修改'
    );
    assert.equal(
      (await page.getByTestId('delivery-verdict-summary').first().innerText()).trim(),
      '缺少边界测试'
    );
    const findingRows = await page.getByTestId('delivery-verdict-finding').allInnerTexts();
    assert.equal(findingRows.length, 1, `findings 数量异常：${JSON.stringify(findingRows)}`);
    assert.equal(findingRows[0].trim(), EXPECTED_FINDING);
    assert.match(
      await page.getByTestId('delivery-verdict-tokens').first().innerText(),
      /tokens \d+ \/ 42/,
      'verdict tokens 展示异常'
    );
    await page.screenshot({ path: path.join(artifactsDir, 'rework-ai-review-1440.png') });

    const reviewRequest = mockProvider.requests.find(
      (item) =>
        item.text.includes('任务说明:') &&
        item.text.includes('独立的代码审阅 Reviewer') &&
        item.text.includes(EXPECTED_FILE)
    );
    assert.ok(reviewRequest, 'mock Provider 未收到 AI 审阅请求');
    assert.equal(
      reviewRequest.headers.authorization,
      'Bearer sk-e2e-rework-key',
      'AI 审阅请求未使用临时 API Key'
    );
    assert.ok(reviewRequest.text.includes(TASK_TITLE), 'AI 审阅 prompt 缺少任务标题');
    assert.ok(reviewRequest.text.includes('实现 src/a.js'), 'AI 审阅 prompt 缺少任务说明关键字');
    assert.ok(
      reviewRequest.text.includes('改动 diff') &&
        reviewRequest.text.includes('+export function parseInput'),
      'AI 审阅 prompt 缺少 diff 内容'
    );
    globalThis.console.log(
      `  AI 审阅 prompt 长度：${reviewRequest.length} 字符，已断言任务说明与 diff 关键字`
    );

    await page.getByTestId('delivery-close').click();
    await deliveryModal.waitFor({ state: 'hidden', timeout: 10_000 });

    globalThis.console.log('4/9 手动「发回返工」在未熔断 Run 上触发 attempt+1');
    const manualTask = await dispatchWorker(MANUAL_TASK_TITLE, MANUAL_TASK_SPEC);
    const manualDeliveryButton = page.getByTestId(`worktree-card-delivery-${manualTask.codeRunId}`);
    await page.getByTestId('worktree-refresh').click();
    await manualDeliveryButton.waitFor({ state: 'visible', timeout: 20_000 });
    await manualDeliveryButton.click();
    await deliveryModal.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForDeliveryCardReady(page);
    await waitForText(page.getByTestId('delivery-title'), MANUAL_TASK_TITLE, '手动返工交付卡标题');
    assert.equal(
      (await page.getByTestId('delivery-rework-count').innerText()).trim(),
      '返工 0/3',
      '手动返工前进度应为 0/3'
    );
    const manualReworkButton = page.getByTestId('delivery-request-rework');
    assert.equal(await manualReworkButton.isEnabled(), true, '未熔断 Run 的「发回返工」应可用');
    const reworkResponsePromise = waitForBridgeResponse(
      page,
      bridge.baseUrl,
      'POST',
      '/extensions/workbench/rework',
      40_000
    );
    await manualReworkButton.click();
    const reworkResponse = await reworkResponsePromise;
    assert.equal(reworkResponse.status(), 200, `手动发回返工失败：HTTP ${reworkResponse.status()}`);
    const reworkPayload = await reworkResponse.json();
    assert.equal(reworkPayload.ok, true, '手动返工响应 ok 非 true');
    assert.equal(reworkPayload.attempt, 1, '手动返工 attempt 应为 1');
    assert.equal(reworkPayload.rework?.attempts, 1, '手动返工后 attempts 应为 1');
    const manualChildId = String(reworkPayload.codeRunId || '');
    assert.ok(
      manualChildId && manualChildId !== manualTask.codeRunId,
      '手动返工未创建新的 Code Run'
    );
    await waitForDeliveryCardReady(page);
    await waitForText(page.getByTestId('delivery-rework-count'), '返工 1/3', '手动返工后进度 1/3');
    const manualChild = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(manualChildId)}`,
      (payload) =>
        payload.run && payload.run.status === 'waiting_approval' && payload.run.exitCode === 0
          ? payload.run
          : null,
      '手动返工续作 Run 完成',
      40_000
    );
    assert.equal(
      manualChild.parentRunId,
      manualTask.codeRunId,
      '手动续作 parentRunId 应指向父 Run'
    );
    await page.screenshot({ path: path.join(artifactsDir, 'rework-manual-1440.png') });
    await page.getByTestId('delivery-close').click();
    await deliveryModal.waitFor({ state: 'hidden', timeout: 10_000 });
    await board.waitFor({ state: 'visible', timeout: 10_000 });
    await page.getByTestId('worktree-close').click();
    await board.waitFor({ state: 'hidden', timeout: 10_000 });
    assert.equal(
      await page.getByTestId('needsyou-badge').count(),
      0,
      '未熔断前不应出现 Needs You 徽标'
    );

    globalThis.console.log('5/9 创建 PR 看护并用假 gh 连续触发 4 次失败检查');
    const watchResult = await bridgeRequest(bridge.baseUrl, sessionToken, '/pr-watches', {
      method: 'POST',
      body: {
        runId: orchestrationRunId,
        codeRunId: rootTask.codeRunId,
        prUrl: PR_URL
      }
    });
    assert.equal(watchResult.status, 201, bridgeFailure('创建 PR 看护', watchResult));
    const watch = watchResult.payload.watch || {};
    const watchId = String(watch.id || '');
    assert.match(watchId, /^pw-[0-9a-f]{12}$/, '创建的 watch.id 不合法');
    assert.equal(watch.runId, orchestrationRunId);
    assert.equal(watch.codeRunId, rootTask.codeRunId);
    assert.equal(watch.prUrl, PR_URL);
    assert.equal(watch.branch, rootRun.branch);
    assert.equal(watch.enabled, true);
    const watchStateFile = path.join(stateDir, 'pr-watches.json');
    assert.ok(fs.existsSync(watchStateFile), 'pr-watches.json 未落盘');
    assert.equal(fs.statSync(watchStateFile).mode & 0o777, 0o600, 'pr-watches.json 权限不是 0600');

    let previousTailId = rootTask.codeRunId;
    let previousRun = rootRun;
    let lastTailId = rootTask.codeRunId;
    let sameWorktreeHops = 0;
    let sameBranchHops = 0;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const checkResult = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/pr-watches/${encodeURIComponent(watchId)}/check`,
        { method: 'POST', body: {}, timeoutMs: 40_000 }
      );
      assert.equal(
        checkResult.status,
        200,
        bridgeFailure(`第 ${attempt} 次 PR 看护检查`, checkResult)
      );
      assert.equal(checkResult.payload.check?.ok, true, `第 ${attempt} 次检查未 ok`);
      assert.equal(
        checkResult.payload.check?.action?.triggered,
        true,
        `第 ${attempt} 次失败检查未触发自动返工：${JSON.stringify(checkResult.payload.check?.action)}`
      );
      const failedName = `ci-fail-${attempt}`;
      assert.ok(
        (checkResult.payload.check?.observed?.failingChecks || []).some(
          (row) => row.name === failedName
        ),
        `第 ${attempt} 次检查未观察到 ${failedName}`
      );

      const delivery = await waitForBridgeJson(
        bridge.baseUrl,
        sessionToken,
        `/extensions/workbench/delivery?codeRunId=${encodeURIComponent(rootTask.codeRunId)}`,
        (payload) =>
          payload.ok &&
          payload.delivery &&
          payload.delivery.rework?.attempts === attempt &&
          payload.delivery.rework?.history?.length === attempt &&
          payload.delivery.target?.codeRunId !== previousTailId
            ? payload.delivery
            : null,
        `自动返工 ${attempt}/3`,
        30_000
      );
      assert.equal(delivery.rework.max, 3, '返工上限不是 3');
      assert.equal(delivery.rework.escalated, false, `第 ${attempt} 次返工不应提前熔断`);
      const lastHistory = delivery.rework.history[attempt - 1];
      assert.equal(lastHistory.fromCodeRunId, previousTailId, 'history.fromCodeRunId 断链');
      assert.equal(lastHistory.reason, 'pr_watch', '自动返工 reason 应为 pr_watch');
      const tailId = String(delivery.target.codeRunId);
      assert.equal(lastHistory.newCodeRunId, tailId, 'history.newCodeRunId 与链尾不一致');

      const childRun = await waitForBridgeJson(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(tailId)}`,
        (payload) =>
          payload.run && payload.run.status === 'waiting_approval' && payload.run.exitCode === 0
            ? payload.run
            : null,
        `自动返工续作 Run ${attempt} 完成`,
        45_000
      );
      assert.equal(childRun.parentRunId, previousTailId, '续作 Run parentRunId 未指向前一个');
      assert.equal(childRun.workspaceId, workspaceId, '续作 Run 未使用同一工作区');
      assert.ok(
        childRun.prompt.includes('PR 看护触发返工') && childRun.prompt.includes(failedName),
        `续作 Run prompt 缺少失败检查反馈 ${failedName}`
      );
      const previousFresh = await bridgeRequest(
        bridge.baseUrl,
        sessionToken,
        `/code/runs/${encodeURIComponent(previousTailId)}`
      );
      assert.equal(previousFresh.status, 200);
      const previousFreshRun = previousFresh.payload.run || {};
      assert.equal(
        previousFreshRun.continuedBy,
        tailId,
        '前一个 Run 的 continuedBy 未指向续作 Run'
      );
      assert.ok(previousFreshRun.checkpointCommit, '父 Run 缺少 checkpointCommit');
      assert.equal(
        childRun.baseCommit,
        previousFreshRun.checkpointCommit,
        '续作 Run baseCommit 应等于父 Run checkpointCommit'
      );
      if (childRun.worktree === previousRun.worktree) sameWorktreeHops += 1;
      if (childRun.branch === previousRun.branch) sameBranchHops += 1;
      const childWorktree = String(childRun.worktree || '');
      const childSource = fs.readFileSync(path.join(childWorktree, EXPECTED_FILE), 'utf8');
      assert.ok(
        childSource.includes('parseInput'),
        `续作 worktree 未继承父链 ${EXPECTED_FILE} 内容`
      );
      const childLog = fs.readFileSync(path.join(childWorktree, 'rework-log.txt'), 'utf8');
      assert.ok(
        childLog.includes(`run=${previousTailId}`) && childLog.includes(`run=${tailId}`),
        '续作 worktree 未继承父链改动并追加本轮改动'
      );

      previousTailId = tailId;
      previousRun = childRun;
      lastTailId = tailId;
      globalThis.console.log(
        `  自动返工 ${attempt}/3：${delivery.rework.attempts}/3 · 链尾 ${tailId}（parentRunId=${childRun.parentRunId}）`
      );
    }

    globalThis.console.log('6/9 第 4 次失败检查达上限 → 熔断升级，不再新建 Run');
    const fourthCheck = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/pr-watches/${encodeURIComponent(watchId)}/check`,
      { method: 'POST', body: {}, timeoutMs: 40_000 }
    );
    assert.equal(fourthCheck.status, 200, bridgeFailure('第 4 次 PR 看护检查', fourthCheck));
    assert.equal(fourthCheck.payload.check?.ok, true, '第 4 次检查未 ok');
    assert.equal(
      fourthCheck.payload.check?.action?.triggered,
      true,
      '第 4 次失败检查未触发升级动作'
    );
    const escalatedDelivery = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      `/extensions/workbench/delivery?codeRunId=${encodeURIComponent(rootTask.codeRunId)}`,
      (payload) =>
        payload.ok &&
        payload.delivery &&
        payload.delivery.rework?.escalated === true &&
        payload.delivery.rework?.attempts === 3
          ? payload.delivery
          : null,
      '第 4 次失败后返工熔断升级',
      20_000
    );
    assert.equal(escalatedDelivery.rework.attempts, 3, '熔断后 attempts 不应增加');
    assert.equal(escalatedDelivery.rework.history.length, 3, '熔断后不应新增返工历史');
    assert.equal(escalatedDelivery.target.codeRunId, lastTailId, '熔断后链尾不应变化');
    const tailRunAfterEscalation = await bridgeRequest(
      bridge.baseUrl,
      sessionToken,
      `/code/runs/${encodeURIComponent(lastTailId)}`
    );
    assert.equal(tailRunAfterEscalation.status, 200);
    assert.equal(
      tailRunAfterEscalation.payload.run?.continuedBy || '',
      '',
      '熔断后不应再创建续作 Run'
    );
    const reworkStateFile = path.join(stateDir, 'rework.json');
    assert.ok(fs.existsSync(reworkStateFile), 'rework.json 未落盘');
    assert.equal(fs.statSync(reworkStateFile).mode & 0o777, 0o600, 'rework.json 权限不是 0600');
    const reworkState = JSON.parse(fs.readFileSync(reworkStateFile, 'utf8'));
    const chainState = reworkState.chains?.[rootTask.codeRunId] || {};
    assert.equal(chainState.attempts, 3, 'rework.json attempts 不是 3');
    assert.equal(chainState.escalated, true, 'rework.json 未标记 escalated');
    assert.equal(chainState.escalationReason, 'rework_limit_reached');
    assert.equal(chainState.escalationCodeRunId, lastTailId);

    const ghCalls = readGhCalls(ghCallsFile);
    assert.equal(ghCalls.length, 4, `假 gh 调用次数应为 4：${JSON.stringify(ghCalls)}`);
    for (const call of ghCalls) {
      assert.equal(call[0], 'pr');
      assert.equal(call[1], 'view');
      assert.equal(call[2], PR_URL);
      assert.equal(call[3], '--json');
    }
    globalThis.console.log(
      `  续作 worktree 复用 ${sameWorktreeHops}/3、branch 复用 ${sameBranchHops}/3（continue_run 以父检查点新建工作树）`
    );

    const needsYou = await waitForBridgeJson(
      bridge.baseUrl,
      sessionToken,
      '/extensions/needs-you',
      (payload) => {
        const items = Array.isArray(payload.items) ? payload.items : [];
        return items.find((item) => item.kind === 'rework_exhausted') ? payload : null;
      },
      'Needs You 出现 rework_exhausted 项',
      20_000
    );
    assert.equal(needsYou.counts?.byKind?.rework_exhausted, 1, 'rework_exhausted 计数不是 1');
    assert.equal(needsYou.counts?.total, 1, `Needs You 总数不是 1：${needsYou.counts?.total}`);
    const reworkItem = needsYou.items.find((item) => item.kind === 'rework_exhausted');
    const expectedItemId = `rework:${rootTask.codeRunId}`;
    assert.equal(reworkItem.id, expectedItemId, 'rework_exhausted 条目 id 不符合链根');
    assert.equal(reworkItem.source, 'rework');
    assert.match(String(reworkItem.title), /返工升级/);
    assert.match(String(reworkItem.title), /返工已达上限/);
    assert.match(String(reworkItem.detail), /已自动返工 3\/3 次/);
    assert.match(String(reworkItem.detail), /返工次数达上限/);
    assert.match(String(reworkItem.detail), /tokens/);
    assert.equal(reworkItem.deepLink?.view, 'worktrees');
    assert.equal(reworkItem.deepLink?.codeRunId, lastTailId);
    assert.equal(reworkItem.deepLink?.open, 'delivery');

    globalThis.console.log('7/9 顶栏 Needs You 轮询出现徽标 1，打开统一收件箱看到「返工升级」');
    const badgeWaitStart = Date.now();
    await page.waitForFunction(
      () => {
        const badge = globalThis.document.querySelector('[data-testid="needsyou-badge"]');
        return Boolean(badge && (badge.textContent || '').trim() === '1');
      },
      null,
      { timeout: 20_000 }
    );
    const badgeElapsed = Date.now() - badgeWaitStart;
    globalThis.console.log(`  顶栏徽标在 ${badgeElapsed}ms 内更新为 1`);
    assert.ok(badgeElapsed <= 15_000, `顶栏 Needs You 轮询过慢：${badgeElapsed}ms`);
    const headerNeedsYou = page
      .locator('[data-testid="open-needsyou"][aria-label="需要你处理（1 项）"]')
      .first();
    await headerNeedsYou.waitFor({ state: 'visible', timeout: 10_000 });

    await page.getByTestId('open-needsyou').first().click();
    const inbox = page.getByTestId('needsyou-modal');
    await inbox.waitFor({ state: 'visible', timeout: 10_000 });
    const reworkGroup = page.getByTestId('needs-you-group-rework_exhausted');
    await waitForVisibleText(reworkGroup, '返工升级分区');
    assert.match(await reworkGroup.innerText(), /返工升级/);
    const reworkRow = page.getByTestId(`needs-you-item-${expectedItemId}`);
    await reworkRow.waitFor({ state: 'visible', timeout: 10_000 });
    const rowText = await reworkRow.innerText();
    assert.match(rowText, /返工升级：返工已达上限/);
    assert.match(rowText, /已自动返工 3\/3 次/);
    assert.match(rowText, /返工次数达上限/);
    assert.equal((await reworkRow.getByTestId('needs-you-item-badge').innerText()).trim(), '返工');
    assert.match(
      (await reworkRow.getByTestId(`needs-you-item-action-${expectedItemId}`).innerText()).trim(),
      /查看结果/
    );
    await page.screenshot({ path: path.join(artifactsDir, 'rework-inbox-1440.png') });

    globalThis.console.log('8/9 390px 收件箱 + 点击升级项跳转交付卡（3/3、升级提示、按钮禁用）');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const inboxLayout = await page.evaluate(() => {
      const doc = globalThis.document;
      const dialog = doc.querySelector('[data-testid="needsyou-modal"]');
      const rect = dialog ? dialog.getBoundingClientRect() : null;
      return {
        innerWidth: globalThis.window.innerWidth,
        scrollWidth: doc.documentElement.scrollWidth,
        left: rect ? rect.left : -1,
        right: rect ? rect.right : -1
      };
    });
    assert.ok(
      inboxLayout.scrollWidth <= inboxLayout.innerWidth + 1,
      `390px 收件箱横向溢出：${JSON.stringify(inboxLayout)}`
    );
    assert.ok(
      inboxLayout.left >= -1 && inboxLayout.right <= inboxLayout.innerWidth + 1,
      `390px 收件箱弹窗超出视口：${JSON.stringify(inboxLayout)}`
    );
    await page.screenshot({ path: path.join(artifactsDir, 'rework-inbox-390.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(300);

    await page.getByTestId(`needs-you-item-action-${expectedItemId}`).click();
    await inbox.waitFor({ state: 'hidden', timeout: 10_000 });
    const jumpBoard = page.getByTestId('worktree-board');
    await jumpBoard.waitFor({ state: 'visible', timeout: 15_000 });
    await deliveryModal.waitFor({ state: 'visible', timeout: 15_000 });
    await waitForDeliveryCardReady(page);
    const escalatedProgress = page.getByTestId('delivery-rework-progress');
    await waitForVisibleText(escalatedProgress, '交付卡返工进度');
    const reworkCountText = (await page.getByTestId('delivery-rework-count').innerText()).trim();
    assert.equal(reworkCountText, '返工 3/3', `返工进度应为 3/3：${reworkCountText}`);
    const escalatedNotice = page.getByTestId('delivery-rework-escalated');
    await waitForVisibleText(escalatedNotice, '交付卡返工升级提示');
    assert.match((await escalatedNotice.innerText()).trim(), /返工已达上限，已升级到 Needs You/);
    assert.equal(
      await page.getByTestId('delivery-request-rework').isDisabled(),
      true,
      '熔断后「发回返工」按钮应禁用'
    );
    const persistedVerdict = page.getByTestId('delivery-verdict').first();
    await persistedVerdict.waitFor({ state: 'visible', timeout: 10_000 });
    assert.match(
      await persistedVerdict.innerText(),
      /需修改[\s\S]*缺少边界测试[\s\S]*\[major\] src\/a\.js:3 请补充空输入测试/
    );
    await page.screenshot({ path: path.join(artifactsDir, 'rework-delivery-escalated-1440.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    await assertNoReadOnly(page, '390px 熔断交付卡', {
      card: '[data-testid="delivery-card"]',
      dialog: '[data-testid="worktree-delivery-modal"]'
    });
    assert.equal(
      await page.getByTestId('delivery-rework-escalated').isVisible(),
      true,
      '390px 下升级提示不可见'
    );
    await page.screenshot({ path: path.join(artifactsDir, 'rework-delivery-escalated-390.png') });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(300);

    globalThis.console.log('9/9 校验真实 bridge 请求与零控制台/页面错误');
    assert.ok(
      observed.filter(
        (item) =>
          item.method === 'GET' &&
          item.pathname === '/extensions/workbench/delivery' &&
          item.status === 200
      ).length >= 3,
      '页面未通过真实 bridge 多次读取交付卡'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/workbench/review' &&
          item.status === 200
      ),
      '页面未通过真实 bridge 提交 AI 审阅'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'POST' &&
          item.pathname === '/extensions/workbench/rework' &&
          item.status === 200
      ),
      '页面未通过真实 bridge 提交手动返工'
    );
    assert.ok(
      observed.some(
        (item) =>
          item.method === 'GET' && item.pathname === '/extensions/needs-you' && item.status === 200
      ),
      '页面未通过真实 bridge 轮询 Needs You'
    );
    assert.deepEqual(pageErrors, [], `页面未捕获错误：${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `控制台错误：${consoleErrors.join(' | ')}`);

    globalThis.console.log('真实 bridge 返工 E2E 通过：');
    globalThis.console.log(
      '  - AI 审阅（mock Provider request_changes）在交付卡显示「需修改/缺少边界测试/major finding」，prompt 含任务说明与 diff'
    );
    globalThis.console.log(
      '  - 假 gh 4 次失败检查：自动返工 attempts 1→2→3，parentRunId/continuedBy 链与检查点继承正确'
    );
    globalThis.console.log(
      '  - 第 4 次失败熔断 escalated=true、不再新建 Run；Needs You 顶栏徽标 1 与「返工升级」分组项'
    );
    globalThis.console.log(
      '  - 点击升级项跳转工作树并自动打开交付卡：返工 3/3、升级提示可见、发回返工禁用'
    );
    globalThis.console.log(
      '  - 手动「发回返工」在未熔断 Run 上触发 attempt 0→1；390px 无横向溢出；零控制台/页面错误'
    );
    globalThis.console.log(`截图目录：${artifactsDir}`);
  } catch (error) {
    if (page && !page.isClosed()) {
      failureScreenshot = path.join(artifactsDir, 'rework-failure.png');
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
    `真实 bridge 返工 E2E 失败：${error instanceof Error ? error.stack : String(error)}`
  );
  process.exitCode = 1;
}
