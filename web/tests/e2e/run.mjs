import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { chromium } from 'playwright-core';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const viteBin = path.join(
  webRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'vite.cmd' : 'vite'
);
const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

const runSummary = {
  id: 'run-e2e',
  objective: 'E2E 冒烟 · 验证工作区与 Inspector',
  status: 'running',
  coordinatorStatus: 'idle',
  coordinatorAgent: 'coordinator',
  workspaceId: 'ws-e2e',
  workspaceName: 'mock-workspace',
  createdAt: '2026-12-16T01:00:00Z',
  updatedAt: '2026-12-16T02:00:00Z'
};

const worker = {
  id: 'dispatch-e2e',
  runId: 'run-e2e',
  taskId: 'task-e2e',
  status: 'running',
  agentName: 'Mock Worker',
  branch: 'feature/e2e-smoke',
  codeRunId: 'cr-e2e',
  diffStat: '1 file changed, +2 -1'
};

const transcript = {
  run: runSummary,
  tasks: [{ id: 'task-e2e', runId: 'run-e2e', title: 'Inspector 冒烟', status: 'in_progress' }],
  dispatches: [worker],
  workers: [worker],
  gates: [],
  messages: [],
  queue: [],
  messageQueue: [],
  coordinatorEvents: [{ kind: 'text', text: '正在核对 Inspector 与工作区布局。' }]
};

const commit = {
  sha: 'abcdef1234567890abcdef1234567890abcdef12',
  shortSha: 'abcdef1',
  subject: 'Polish inspector smoke flow',
  author: 'E2E Tester',
  date: '2026-12-16T01:30:00Z',
  additions: 2,
  deletions: 1
};

const sampleDiff = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 const greeting = 'hello';
-const oldValue = 1;
+const newValue = 2;
+const added = true;
 export default greeting;`;

const filteredDiff = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,2 +1,3 @@
 const greeting = 'hello';
-const oldValue = 1;
+const newValue = 2;
 export default greeting;`;

function findChromium() {
  const home = os.homedir();
  const candidates = [
    process.env.CHROME_BIN,
    path.join(home, '.local', 'lib', 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
    path.join(home, '.local', 'lib', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable'
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // 继续查找下一个可用浏览器。
    }
  }
  throw new Error('未找到可执行的 Chromium。请设置 CHROME_BIN 或安装系统 Chromium/Google Chrome。');
}

async function launchBrowser(executablePath) {
  const args = ['--no-sandbox', '--disable-dev-shm-usage'];
  try {
    return await chromium.launch({ executablePath, headless: true, args });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/MachPortRendezvousServer|bootstrap_check_in|Permission denied/i.test(message)) {
      throw error;
    }
    globalThis.console.log(
      '检测到沙箱 MachPortRendezvous 权限限制，使用 --single-process --no-zygote 重试无头浏览器。'
    );
    return chromium.launch({
      executablePath,
      headless: true,
      args: [...args, '--single-process', '--no-zygote']
    });
  }
}

function runBuild() {
  const result = spawnSync(pnpmBin, ['build'], {
    cwd: webRoot,
    env: process.env,
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`pnpm build 失败（exit ${String(result.status)}）`);
  }
}

async function findFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 4173;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHttp(url, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`vite preview 提前退出（exit ${String(child.exitCode)}）`);
    }
    try {
      const response = await globalThis.fetch(url, {
        signal: globalThis.AbortSignal.timeout(1500)
      });
      if (response.ok) return;
    } catch {
      // 服务尚未就绪，继续轮询。
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  throw new Error(`等待 vite preview 就绪超时：${url}`);
}

async function startPreview(port) {
  const child = spawn(
    viteBin,
    ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: webRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  let logs = '';
  child.stdout.on('data', (chunk) => {
    logs += String(chunk);
    if (logs.length > 24_000) logs = logs.slice(-24_000);
  });
  child.stderr.on('data', (chunk) => {
    logs += String(chunk);
    if (logs.length > 24_000) logs = logs.slice(-24_000);
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForHttp(url, child);
  } catch (error) {
    child.kill('SIGKILL');
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${logs.trim()}`);
  }
  return { child, url, logs: () => logs };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish();
    }, 3000);
    child.once('exit', finish);
    child.kill('SIGTERM');
  });
}

function installBridgeMocks() {
  const state = {
    pushCalls: 0,
    comments: [],
    diffCalls: [],
    commentPosts: [],
    goal: null,
    checkpointSeq: 0,
    checkpoints: []
  };
  const corsHeaders = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, X-Agent-Office-Session',
    'access-control-max-age': '600'
  };

  async function fulfillJson(route, payload, status = 200) {
    await route.fulfill({
      status,
      headers: {
        ...corsHeaders,
        'content-type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify(payload)
    });
  }

  function readBody(request) {
    try {
      const raw = request.postData();
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function currentTranscript() {
    return {
      ...transcript,
      run: { ...runSummary, goal: state.goal }
    };
  }

  function makeCheckpoint(label, kind = 'manual') {
    state.checkpointSeq += 1;
    return {
      id: `cp-e2e-${state.checkpointSeq}`,
      runId: 'run-e2e',
      label,
      kind,
      createdAt: `2026-12-16T02:0${state.checkpointSeq}:00Z`,
      head: '1111111111111111111111111111111111111111',
      commit: `${String(state.checkpointSeq).repeat(40)}`,
      branch: 'feature/e2e-smoke',
      ref: `refs/agent-office/checkpoints/run-e2e/cp-e2e-${state.checkpointSeq}`,
      fileCount: 2,
      files: [
        { path: 'src/app.ts', status: 'modified' },
        { path: 'README.md', status: 'modified' }
      ],
      restoredAt: ''
    };
  }

  async function handler(route) {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders, body: '' });
      return;
    }

    const url = new URL(request.url());
    const pathname = url.pathname;
    const query = url.searchParams;

    if (pathname === '/orchestration/runs' && method === 'GET') {
      await fulfillJson(route, { runs: [{ ...runSummary, goal: state.goal }] });
      return;
    }
    if (pathname === '/orchestration/runs/current' && method === 'GET') {
      await fulfillJson(route, { ok: true, run: runSummary, currentRunId: runSummary.id });
      return;
    }
    if (pathname === '/orchestration/runs' && method === 'POST') {
      const body = readBody(request);
      await fulfillJson(
        route,
        {
          run: {
            ...runSummary,
            id: 'run-created',
            objective: String(body.objective || '新建运行')
          }
        },
        201
      );
      return;
    }
    if (pathname === '/orchestration/runs/run-e2e/transcript' && method === 'GET') {
      await fulfillJson(route, currentTranscript());
      return;
    }
    if (pathname === '/orchestration/runs/run-e2e' && method === 'GET') {
      await fulfillJson(route, currentTranscript());
      return;
    }
    if (pathname === '/orchestration/runs/run-e2e/goal') {
      if (method === 'GET') {
        await fulfillJson(route, { runId: 'run-e2e', goal: state.goal });
        return;
      }
      if (method === 'POST') {
        const body = readBody(request);
        const criteria = typeof body.criteria === 'string' ? body.criteria.trim() : '';
        const verifyCommand =
          typeof body.verifyCommand === 'string' ? body.verifyCommand.trim() : '';
        const maxIterations = body.maxIterations ?? 5;
        if (!criteria || criteria.length > 4000) {
          await fulfillJson(
            route,
            { error: 'criteria must not be empty', code: 'bad_goal_criteria' },
            400
          );
          return;
        }
        if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 20) {
          await fulfillJson(
            route,
            {
              error: 'maxIterations must be an integer between 1 and 20',
              code: 'bad_goal_max_iterations'
            },
            400
          );
          return;
        }
        state.goal = {
          criteria,
          verifyCommand,
          maxIterations,
          iterations: 0,
          status: 'active',
          lastCheck: null,
          history: [],
          createdAt: '2026-12-16T02:00:00Z',
          updatedAt: '2026-12-16T02:00:00Z'
        };
        await fulfillJson(route, { goal: state.goal });
        return;
      }
      if (method === 'DELETE') {
        if (state.goal) {
          state.goal = {
            ...state.goal,
            status: 'cleared',
            updatedAt: '2026-12-16T02:05:00Z'
          };
        }
        await fulfillJson(route, { goal: state.goal });
        return;
      }
    }
    if (pathname === '/orchestration/runs/run-e2e/goal/pause' && method === 'POST') {
      const body = readBody(request);
      if (!state.goal) {
        await fulfillJson(route, { error: 'run has no goal', code: 'goal_not_set' }, 409);
        return;
      }
      if (['met', 'max_reached', 'cleared'].includes(state.goal.status)) {
        await fulfillJson(route, { error: 'goal is already terminal', code: 'goal_terminal' }, 409);
        return;
      }
      state.goal = {
        ...state.goal,
        status: body.paused === true ? 'paused' : 'active',
        updatedAt: '2026-12-16T02:02:00Z'
      };
      await fulfillJson(route, { goal: state.goal });
      return;
    }
    if (pathname === '/orchestration/runs/run-e2e/checkpoints') {
      if (method === 'GET') {
        await fulfillJson(route, {
          runId: 'run-e2e',
          checkpoints: state.checkpoints,
          limits: { max: 30, labelMax: 120 },
          audit: []
        });
        return;
      }
      if (method === 'POST') {
        const body = readBody(request);
        const label =
          typeof body.label === 'string' && body.label.trim()
            ? body.label.trim().slice(0, 120)
            : '手动检查点';
        const checkpoint = makeCheckpoint(label);
        state.checkpoints = [checkpoint, ...state.checkpoints];
        await fulfillJson(route, { checkpoint }, 201);
        return;
      }
    }
    const checkpointAction = pathname.match(
      /^\/orchestration\/runs\/run-e2e\/checkpoints\/([^/]+)\/(restore)$/
    );
    if (checkpointAction && method === 'POST') {
      const checkpoint = state.checkpoints.find((row) => row.id === checkpointAction[1]);
      if (!checkpoint) {
        await fulfillJson(route, { error: 'checkpoint not found', code: 'not_found' }, 404);
        return;
      }
      const safetyCheckpoint = makeCheckpoint('恢复前自动保存', 'safety');
      const restored = { ...checkpoint, restoredAt: '2026-12-16T02:06:00Z' };
      state.checkpoints = [
        safetyCheckpoint,
        restored,
        ...state.checkpoints.filter((row) => row.id !== checkpoint.id)
      ];
      await fulfillJson(route, {
        restored,
        safetyCheckpoint,
        head: restored.head
      });
      return;
    }
    const checkpointPath = pathname.match(/^\/orchestration\/runs\/run-e2e\/checkpoints\/([^/]+)$/);
    if (checkpointPath && method === 'DELETE') {
      const checkpointId = checkpointPath[1];
      const exists = state.checkpoints.some((row) => row.id === checkpointId);
      if (!exists) {
        await fulfillJson(route, { error: 'checkpoint not found', code: 'not_found' }, 404);
        return;
      }
      state.checkpoints = state.checkpoints.filter((row) => row.id !== checkpointId);
      await fulfillJson(route, { deleted: true });
      return;
    }
    if (pathname === '/orchestration/runs/run-e2e/queue' && method === 'GET') {
      await fulfillJson(route, { queue: [] });
      return;
    }
    if (pathname === '/orchestration/runs/run-e2e/messages' && method === 'POST') {
      await fulfillJson(route, { ok: true, action: 'delivered', status: 'delivered' });
      return;
    }
    if (pathname.startsWith('/orchestration/gates/') && method === 'POST') {
      await fulfillJson(route, { ok: true });
      return;
    }
    if (pathname === '/code/workspaces' && method === 'GET') {
      await fulfillJson(route, {
        workspaces: [
          {
            id: 'ws-e2e',
            name: 'mock-workspace',
            path: '/mock/worktree/e2e',
            remote: 'origin'
          }
        ]
      });
      return;
    }
    if (pathname === '/code/runs' && method === 'GET') {
      await fulfillJson(route, { runs: [] });
      return;
    }
    if (pathname === '/system/local-agents' && method === 'GET') {
      await fulfillJson(route, {
        agents: [{ id: 'mock-agent', name: 'Mock Agent', version: '1.0.0' }]
      });
      return;
    }
    if (pathname === '/providers' && method === 'GET') {
      await fulfillJson(route, {
        providers: [{ id: 'mock-provider', name: 'Mock Provider', models: ['mock-model'] }]
      });
      return;
    }
    if (pathname === '/remote/hosts' && method === 'GET') {
      await fulfillJson(route, {
        hosts: [{ id: 'local', name: '本机', kind: 'local', status: 'online' }]
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e' && method === 'GET') {
      await fulfillJson(route, {
        run: {
          id: 'cr-e2e',
          branch: worker.branch,
          status: 'waiting_approval',
          pushedRemote: '',
          pushedBranch: ''
        }
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e/files' && method === 'GET') {
      const rel = query.get('path') || '';
      const entries =
        rel === ''
          ? [
              { name: 'src', path: 'src', type: 'dir', size: 0, hidden: false, gitStatus: '' },
              {
                name: 'README.md',
                path: 'README.md',
                type: 'file',
                size: 26,
                hidden: false,
                gitStatus: 'M'
              }
            ]
          : rel === 'src'
            ? [
                {
                  name: 'main.ts',
                  path: 'src/main.ts',
                  type: 'file',
                  size: 32,
                  hidden: false,
                  gitStatus: 'A'
                }
              ]
            : [];
      await fulfillJson(route, {
        tree: {
          worktree: '/mock/worktree/e2e',
          path: rel,
          entries,
          truncated: false
        }
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e/file' && method === 'GET') {
      const rel = query.get('path') || '';
      if (rel === 'README.md') {
        await fulfillJson(route, {
          file: {
            path: 'README.md',
            name: 'README.md',
            size: 26,
            binary: false,
            truncated: false,
            content: 'Hello from mock worktree\n'
          }
        });
        return;
      }
      if (rel === 'src/main.ts') {
        await fulfillJson(route, {
          file: {
            path: 'src/main.ts',
            name: 'main.ts',
            size: 32,
            binary: false,
            truncated: false,
            content: "export const greeting = 'hello';\n"
          }
        });
        return;
      }
      await fulfillJson(route, { error: 'file not found', code: 'file_not_found' }, 404);
      return;
    }
    if (pathname === '/code/runs/cr-e2e/diff' && method === 'GET') {
      const scope = query.get('scope') || 'turn';
      const ignoreWhitespace = query.get('ignoreWhitespace') === '1';
      state.diffCalls.push({ scope, ignoreWhitespace });
      await fulfillJson(route, {
        ok: true,
        runId: 'cr-e2e',
        scope,
        scopeLabel: scope === 'commit' ? 'Commit' : scope,
        branch: worker.branch,
        baseBranch: 'main',
        diff: ignoreWhitespace ? filteredDiff : sampleDiff,
        diffStat: '1 file changed, +2 -1',
        truncated: false,
        ignoreWhitespace,
        commits: [commit],
        commit: scope === 'commit' ? commit : null,
        reviewComments: state.comments,
        stats: { files: [{ path: 'src/app.ts', additions: 2, deletions: 1 }] }
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e/commits' && method === 'GET') {
      await fulfillJson(route, { ok: true, commits: [commit] });
      return;
    }
    if (pathname === '/code/runs/cr-e2e/comments') {
      if (method === 'GET') {
        await fulfillJson(route, { ok: true, runId: 'cr-e2e', comments: state.comments });
        return;
      }
      if (method === 'POST') {
        const body = readBody(request);
        state.commentPosts.push(body);
        const comment = {
          id: 'c-e2e',
          file: String(body.file || ''),
          line: Number(body.line || 0),
          lineEnd: Number(body.lineEnd || body.line || 0),
          side: 'new',
          body: String(body.body || ''),
          lineContent: String(body.lineContent || ''),
          scope: String(body.scope || 'turn'),
          commit: typeof body.commit === 'string' ? body.commit : '',
          orchestrationRunId: String(body.orchestrationRunId || ''),
          dispatchId: String(body.dispatchId || ''),
          target: String(body.target || ''),
          targetType: 'worker',
          mode: 'immediate',
          requestId: String(body.requestId || ''),
          deliveryStatus: 'delivered',
          deliveryAction: 'followup',
          replyStatus: 'pending',
          replySummary: '',
          error: '',
          createdAt: '2026-12-16T02:00:00Z'
        };
        state.comments = [comment];
        await fulfillJson(
          route,
          { ok: true, comment, delivery: { status: 'delivered', action: 'followup' } },
          201
        );
        return;
      }
    }
    if (pathname === '/code/runs/cr-e2e/push' && method === 'POST') {
      state.pushCalls += 1;
      const body = readBody(request);
      if (body.confirm !== true || body.remote !== 'origin') {
        await fulfillJson(
          route,
          {
            ok: false,
            error: 'push requires explicit confirmation (confirm=true)',
            code: 'push_confirmation_required'
          },
          409
        );
        return;
      }
      await fulfillJson(route, {
        ok: true,
        run: {
          id: 'cr-e2e',
          pushedRemote: 'origin',
          pushedBranch: worker.branch,
          pushConfirmedAt: '2026-12-16T02:03:04Z',
          pushedAt: '2026-12-16T02:03:04Z'
        },
        output: 'Everything up-to-date'
      });
      return;
    }

    await fulfillJson(
      route,
      { error: `mock bridge route not found: ${method} ${pathname}`, code: 'mock_not_found' },
      404
    );
  }

  return { handler, state };
}

async function checkTestIds(page, ids) {
  for (const id of ids) {
    await page
      .locator(`[data-testid="${id}"]`)
      .first()
      .waitFor({ state: 'visible', timeout: 15_000 })
      .catch(() => {
        throw new Error(`缺少可见元素 data-testid="${id}"`);
      });
  }
}

async function openNewRunModal(page) {
  const header = page.getByTestId('workspace-header');
  const button = header.getByRole('button', { name: /新建运行/ }).first();
  await button.click({ timeout: 5000 });
  const modal = page.getByTestId('new-run-modal');
  await modal.waitFor({ state: 'visible', timeout: 5000 });
  return modal;
}

async function runChecks(page, baseUrl, state, artifactDir) {
  const failures = [];
  const consoleErrors = [];
  const pageErrors = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/favicon\.ico/i.test(text)) return;
    consoleErrors.push(text);
  });

  async function check(name, fn) {
    try {
      await fn();
    } catch (error) {
      failures.push(`${name}：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });

  await checkTestIds(page, [
    'workspace-shell',
    'workspace-sidebar',
    'workspace-header',
    'session-stream',
    'composer',
    'inspector',
    'workspace-statusbar'
  ]);

  const desktopScreenshot = path.join(artifactDir, 'desktop-1440.png');
  const mobileScreenshot = path.join(artifactDir, 'mobile-390.png');

  await check('Inspector 文件树与预览', async () => {
    const inspector = page.getByTestId('inspector');
    await inspector.getByRole('button', { name: 'README.md' }).waitFor({
      state: 'visible',
      timeout: 10_000
    });
    await inspector.getByRole('button', { name: 'README.md' }).click();
    const preview = page.getByTestId('file-preview-content');
    await preview.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await preview.textContent()) || '', /Hello from mock worktree/);
    await page.getByRole('button', { name: '返回文件树' }).click();
    await inspector.getByRole('button', { name: 'README.md' }).waitFor({
      state: 'visible',
      timeout: 5000
    });
  });

  await check('Inspector Changes 行内评论', async () => {
    const inspector = page.getByTestId('inspector');
    await inspector.getByRole('tab', { name: 'Changes' }).click();
    await inspector.getByText('const newValue = 2;').waitFor({
      state: 'visible',
      timeout: 10_000
    });

    const lineTwo = inspector.getByRole('option', { name: /第 2 行/ });
    const lineThree = inspector.getByRole('option', { name: /第 3 行/ });
    await lineTwo.click();
    await lineThree.click({ modifiers: ['Shift'] });
    await inspector.getByTestId('comment-composer').waitFor({ state: 'visible' });

    await inspector.getByLabel('行内评论内容').fill('请补充 E2E 断言');
    await inspector.getByTestId('send-comment').click();
    await inspector.getByTestId('comment-submit-notice').waitFor({
      state: 'visible',
      timeout: 5000
    });
    const receipt = inspector.getByTestId('review-comment-c-e2e');
    await receipt.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await receipt.textContent()) || '', /请补充 E2E 断言/);
    assert.match((await receipt.textContent()) || '', /已投递/);
    const posted = state.commentPosts.at(-1);
    assert.equal(posted?.file, 'src/app.ts');
    assert.equal(posted?.line, 2);
    assert.equal(posted?.lineEnd, 3);
    assert.equal(posted?.side, 'new');
    assert.equal(posted?.dispatchId, 'dispatch-e2e');
    assert.equal(posted?.target, 'dispatch-e2e');
  });

  await check('Push 取消不发请求，确认才发送 confirm:true', async () => {
    const inspector = page.getByTestId('inspector');
    const pushCallsBefore = state.pushCalls;
    await inspector.getByRole('button', { name: 'Push…' }).click();
    const dialog = page.getByRole('dialog', { name: '确认推送' });
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await dialog.textContent()) || '', /推送将发送提交到远端，需要明确确认/);
    assert.match((await dialog.textContent()) || '', /origin/);
    assert.match((await dialog.textContent()) || '', /feature\/e2e-smoke/);
    await dialog.getByRole('button', { name: '取消' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.pushCalls, pushCallsBefore);

    await inspector.getByRole('button', { name: 'Push…' }).click();
    const confirmDialog = page.getByRole('dialog', { name: '确认推送' });
    await confirmDialog.getByRole('button', { name: '确认推送' }).click();
    const success = page.getByTestId('push-success');
    await success.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await success.textContent()) || '', /pushConfirmedAt：2026-12-16T02:03:04Z/);
    assert.equal(state.pushCalls, pushCallsBefore + 1);
    await confirmDialog.getByRole('button', { name: '取消' }).click();
    await confirmDialog.waitFor({ state: 'hidden', timeout: 5000 });
  });

  await check('Goals 表单校验、保存、暂停继续与清除确认', async () => {
    const inspector = page.getByTestId('inspector');
    await inspector.getByRole('tab', { name: '目标' }).click();
    const panel = inspector.getByTestId('goal-panel');
    await panel.getByTestId('goal-criteria-input').waitFor({
      state: 'visible',
      timeout: 5000
    });

    await panel.getByTestId('goal-save').click();
    await panel.getByTestId('goal-error').waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await panel.getByTestId('goal-error').textContent()) || '', /请填写完成标准/);

    await panel.getByTestId('goal-criteria-input').fill('完成 E2E 验收并验证工作区');
    await panel.getByTestId('goal-verify-input').fill('pnpm test');
    await panel.getByTestId('goal-max-iterations').fill('3');
    await panel.getByTestId('goal-save').click();

    const status = panel.getByTestId('goal-status');
    await status.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await status.getAttribute('data-status'), 'active');
    assert.match((await status.textContent()) || '', /进行中/);
    assert.match((await panel.getByTestId('goal-iteration').textContent()) || '', /0 \/ 3/);
    assert.equal(state.goal?.criteria, '完成 E2E 验收并验证工作区');
    assert.equal(state.goal?.maxIterations, 3);

    await panel.getByTestId('goal-pause').click();
    await panel.getByTestId('goal-resume').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await status.getAttribute('data-status'), 'paused');
    assert.equal(state.goal?.status, 'paused');

    await panel.getByTestId('goal-resume').click();
    await panel.getByTestId('goal-pause').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await status.getAttribute('data-status'), 'active');
    assert.equal(state.goal?.status, 'active');
    await page.screenshot({
      path: path.join(artifactDir, 'desktop-goal.png'),
      fullPage: true
    });

    await panel.getByTestId('goal-clear').click();
    let dialog = page.getByTestId('goal-clear-modal');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    await dialog.getByRole('button', { name: '取消' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.goal?.status, 'active');

    await panel.getByTestId('goal-clear').click();
    dialog = page.getByTestId('goal-clear-modal');
    await dialog.getByTestId('goal-clear-confirm').click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(await status.getAttribute('data-status'), 'cleared');
    assert.equal(state.goal?.status, 'cleared');
  });

  await check('Checkpoints 创建、恢复确认与删除确认', async () => {
    const inspector = page.getByTestId('inspector');
    await inspector.getByRole('tab', { name: '检查点' }).click();
    const panel = inspector.getByTestId('checkpoints-panel');
    await panel.getByTestId('checkpoints-empty').waitFor({
      state: 'visible',
      timeout: 5000
    });

    const labelInput = panel.getByTestId('checkpoint-label-input');
    await labelInput.fill('E2E 基线');
    await panel.getByTestId('checkpoint-create').click();
    const firstItem = panel.getByTestId('checkpoint-item').first();
    await firstItem.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await firstItem.textContent()) || '', /E2E 基线/);
    assert.equal(await labelInput.inputValue(), '');
    assert.equal(state.checkpoints.length, 1);

    await firstItem.getByTestId('checkpoint-restore').click();
    let dialog = page.getByTestId('checkpoint-confirm-modal');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await dialog.textContent()) || '', /恢复后当前改动会先自动保存为安全检查点/);
    await dialog.getByRole('button', { name: '取消' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.checkpoints[0]?.restoredAt, '');

    await firstItem.getByTestId('checkpoint-restore').click();
    dialog = page.getByTestId('checkpoint-confirm-modal');
    await dialog.getByTestId('checkpoint-restore-confirm').click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    const notice = panel.getByTestId('checkpoint-notice');
    await notice.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await notice.textContent()) || '', /已生成安全检查点/);
    assert.equal(state.checkpoints.length, 2);
    assert.equal(await panel.getByTestId('checkpoint-item').count(), 2);

    const safetyItem = panel.getByTestId('checkpoint-item').filter({ hasText: '恢复前自动保存' });
    await safetyItem.getByTestId('checkpoint-delete').click();
    dialog = page.getByTestId('checkpoint-confirm-modal');
    await dialog.getByTestId('checkpoint-delete-confirm').click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    await safetyItem.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(state.checkpoints.length, 1);
  });

  await page.screenshot({ path: desktopScreenshot, fullPage: true });

  await check('新建运行弹窗打开与 Esc 关闭', async () => {
    const modal = await openNewRunModal(page);
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden', timeout: 2500 });
  });

  const modalStillVisible = await page
    .getByTestId('new-run-modal')
    .isVisible()
    .catch(() => false);
  await check('新建运行弹窗关闭按钮', async () => {
    const modal = modalStillVisible
      ? page.getByTestId('new-run-modal')
      : await openNewRunModal(page);
    const closeButton = modal.getByRole('button', { name: /关闭|取消/ }).first();
    await closeButton.click();
    await modal.waitFor({ state: 'hidden', timeout: 5000 });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(async () => {
    await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
  });

  await check('390px 视口无横向溢出', async () => {
    const metrics = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      documentScrollWidth: globalThis.document.documentElement.scrollWidth,
      bodyScrollWidth: globalThis.document.body.scrollWidth
    }));
    assert.equal(metrics.innerWidth, 390);
    assert.ok(
      metrics.documentScrollWidth <= metrics.innerWidth + 1,
      `documentElement.scrollWidth=${metrics.documentScrollWidth} > ${metrics.innerWidth}`
    );
    assert.ok(
      metrics.bodyScrollWidth <= metrics.innerWidth + 1,
      `body.scrollWidth=${metrics.bodyScrollWidth} > ${metrics.innerWidth}`
    );
  });

  await check('390px Inspector 检查点面板无横向溢出', async () => {
    const openInspector = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '打开审查面板' });
    if (await openInspector.isVisible().catch(() => false)) {
      await openInspector.click();
    }
    const panel = page.getByTestId('checkpoints-panel');
    await panel.waitFor({ state: 'visible', timeout: 5000 });
    const metrics = await panel.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth
    }));
    assert.ok(
      metrics.scrollWidth <= metrics.clientWidth + 1,
      `checkpoints-panel scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`
    );
    const documentMetrics = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      documentScrollWidth: globalThis.document.documentElement.scrollWidth,
      bodyScrollWidth: globalThis.document.body.scrollWidth
    }));
    assert.ok(documentMetrics.documentScrollWidth <= documentMetrics.innerWidth + 1);
    assert.ok(documentMetrics.bodyScrollWidth <= documentMetrics.innerWidth + 1);
  });

  await page.screenshot({ path: mobileScreenshot, fullPage: true });

  await check('控制台无未捕获错误', async () => {
    assert.deepEqual(pageErrors, [], `pageerror: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `console.error: ${consoleErrors.join(' | ')}`);
  });

  return { failures, desktopScreenshot, mobileScreenshot };
}

async function main() {
  runBuild();
  const port = await findFreePort();
  const preview = await startPreview(port);
  let browser;

  try {
    const executablePath = findChromium();
    browser = await launchBrowser(executablePath);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN'
    });
    const page = await context.newPage();

    await page.route(`${preview.url}/favicon.ico`, (route) =>
      route.fulfill({ status: 204, body: '' })
    );
    const { handler, state } = installBridgeMocks();
    await page.route('http://127.0.0.1:8787/**', handler);

    const artifactDir = path.join(os.tmpdir(), 'agent-office-e2e');
    fs.mkdirSync(artifactDir, { recursive: true });
    const result = await runChecks(page, preview.url, state, artifactDir);

    if (result.failures.length) {
      globalThis.console.error('\nE2E 失败：');
      result.failures.forEach((message, index) => {
        globalThis.console.error(`${index + 1}. ${message}`);
      });
      globalThis.console.error(`截图已保留：${result.desktopScreenshot}`);
      globalThis.console.error(`移动截图已保留：${result.mobileScreenshot}`);
      process.exitCode = 1;
      return;
    }

    globalThis.console.log(
      'E2E 冒烟通过：桌面 1440、移动 390、桥接 mock 与 Inspector 交互全部通过。'
    );
    globalThis.console.log(`桌面截图：${result.desktopScreenshot}`);
    globalThis.console.log(`移动截图：${result.mobileScreenshot}`);
  } catch (error) {
    globalThis.console.error(
      `E2E 启动或断言失败：${error instanceof Error ? error.stack : String(error)}`
    );
    const logs = preview.logs().trim();
    if (logs) globalThis.console.error(`vite preview 日志：\n${logs}`);
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    await stopChild(preview.child);
  }
}

await main();
