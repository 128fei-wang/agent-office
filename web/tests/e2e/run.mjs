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
  status: 'waiting_approval',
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
    commitCalls: 0,
    prCalls: 0,
    prWatchCreateCalls: 0,
    prWatchCheckCalls: 0,
    prWatchGetCalls: 0,
    prWatchToggleCalls: 0,
    prWatchDeleteCalls: 0,
    prWatches: [],
    comments: [],
    diffCalls: [],
    commentPosts: [],
    deleteRunCalls: 0,
    streamCalls: 0,
    removed: false,
    goal: null,
    checkpointSeq: 0,
    checkpoints: [],
    multiRepoScanCalls: 0,
    multiRepoProjectCreates: [],
    multiRepoFolderCreates: [],
    multiRepoCommitCalls: [],
    multiRepoReleaseCalls: [],
    multiRepoDeleteCalls: 0,
    multiRepoProjects: [],
    multiRepoTasks: [],
    multiRepoCommitted: false,
    multiRepoReleased: false,
    codeRun: {
      id: 'cr-e2e',
      branch: worker.branch,
      status: 'waiting_approval',
      prompt: '实现审阅提交与 PR 闭环',
      baseBranch: 'dev',
      projectMode: 'git',
      worktreeMode: 'new-top-level',
      worktreeState: 'present',
      committedAt: '',
      pushedAt: '',
      pushConfirmedAt: '',
      pushedRemote: '',
      pushedBranch: '',
      mergeCommit: '',
      prUrl: ''
    }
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

  const multiRepoScanMembers = [
    {
      name: 'service-a',
      path: '/workspace-parent/service-a',
      kind: 'git',
      baseBranch: 'main',
      remote: 'origin'
    },
    {
      name: 'service-b',
      path: '/workspace-parent/service-b',
      kind: 'git',
      baseBranch: 'develop',
      remote: ''
    },
    {
      name: 'shared-docs',
      path: '/workspace-parent/shared-docs',
      kind: 'dir',
      baseBranch: '',
      remote: ''
    }
  ];

  function multiRepoDelay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function multiRepoFolderView(folder) {
    if (!state.multiRepoReleased) return { ...folder };
    return {
      ...folder,
      status: 'released',
      releasedAt: '2026-12-16T10:20:00Z',
      updatedAt: '2026-12-16T10:20:00Z'
    };
  }

  function multiRepoInspect(folder) {
    const released = state.multiRepoReleased;
    return {
      taskFolderId: folder.id,
      branch: folder.branch,
      path: folder.path,
      clean: !released && state.multiRepoCommitted,
      members: folder.members.map((member) => {
        if (member.kind === 'dir') {
          return {
            name: member.name,
            kind: 'dir',
            path: `${folder.path}/${member.name}`,
            branch: '',
            baseBranch: '',
            baseCommit: '',
            exists: !released,
            dirty: false,
            dirtyFiles: [],
            status: released ? 'missing' : 'linked'
          };
        }
        return {
          name: member.name,
          kind: 'git',
          path: `${folder.path}/${member.name}`,
          branch: folder.branch,
          baseBranch: member.baseBranch,
          baseCommit: '0123456789abcdef0123456789abcdef01234567',
          exists: !released,
          head: state.multiRepoCommitted ? 'def5678' : 'abc1234',
          dirty: !released && !state.multiRepoCommitted && member.name === 'service-a',
          dirtyFiles:
            !released && !state.multiRepoCommitted && member.name === 'service-a'
              ? ['README.md']
              : [],
          ahead: 2,
          diffStat: 'README.md | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)',
          status: released ? 'missing' : 'worktree'
        };
      })
    };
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
      const includeRemoved = ['1', 'true', 'yes'].includes(
        String(query.get('removed') || '').toLowerCase()
      );
      const archivedRun = {
        ...runSummary,
        goal: state.goal,
        removed: true,
        archived: true,
        removedAt: '2026-12-16T02:04:00Z'
      };
      await fulfillJson(route, {
        runs: state.removed
          ? includeRemoved
            ? [archivedRun]
            : []
          : [{ ...runSummary, goal: state.goal }],
        removed: includeRemoved,
        removedRuns: state.removed && includeRemoved ? [archivedRun] : []
      });
      return;
    }
    if (pathname === '/orchestration/runs/current' && method === 'GET') {
      await fulfillJson(
        route,
        state.removed
          ? { ok: true, currentRunId: '' }
          : { ok: true, run: runSummary, currentRunId: runSummary.id }
      );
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
    if (pathname === '/orchestration/runs/run-e2e/stream' && method === 'GET') {
      state.streamCalls += 1;
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders,
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store'
        },
        body: [
          'id: 1',
          'event: ready',
          'data: {"runId":"run-e2e","seq":1}',
          '',
          'event: end',
          'data: {"runId":"run-e2e","reason":"timeout"}',
          '',
          ''
        ].join('\n')
      });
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
    if (pathname === '/orchestration/runs/run-e2e' && method === 'DELETE') {
      state.deleteRunCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 300));
      state.removed = true;
      await fulfillJson(route, {
        ok: true,
        run: {
          ...runSummary,
          goal: state.goal,
          removed: true,
          archived: true,
          removedAt: '2026-12-16T02:04:00Z'
        }
      });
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
    if (pathname === '/data/health' && method === 'GET') {
      await fulfillJson(route, {
        ok: true,
        report: {
          generatedAt: '2026-12-16T10:00:00Z',
          version: '1',
          overall: 'ok',
          data: {
            status: 'ok',
            checks: [
              {
                id: 'data.orchestration.file',
                status: 'ok',
                summary: 'mock orchestration 状态可读取'
              }
            ],
            counts: { ok: 1, warn: 0, error: 0, skip: 0, total: 1 }
          },
          sources: {
            status: 'ok',
            checks: [
              {
                id: 'sources.providers.structure',
                status: 'ok',
                summary: 'mock provider 配置结构合法'
              }
            ]
          }
        }
      });
      return;
    }
    if (pathname === '/multi-repo/projects' && method === 'GET') {
      await multiRepoDelay(320);
      await fulfillJson(route, {
        projects: state.multiRepoProjects.map((project) => ({
          ...project,
          members: project.members.map((member) => ({ ...member }))
        }))
      });
      return;
    }
    if (pathname === '/multi-repo/scan' && method === 'POST') {
      state.multiRepoScanCalls += 1;
      const body = readBody(request);
      await multiRepoDelay(300);
      const root = typeof body.root === 'string' ? body.root : '';
      if (!root.startsWith('/')) {
        await fulfillJson(route, { error: 'root must be an absolute path', code: 'bad_path' }, 400);
        return;
      }
      await fulfillJson(route, {
        root,
        members: multiRepoScanMembers.map((member) => ({
          ...member,
          path: `${root}/${member.name}`
        }))
      });
      return;
    }
    if (pathname === '/multi-repo/projects' && method === 'POST') {
      const body = readBody(request);
      state.multiRepoProjectCreates.push(body);
      await multiRepoDelay(300);
      const root = String(body.root || '');
      const members = Array.isArray(body.members)
        ? body.members.map((member) => ({
            name: String(member.name || ''),
            path: `${root}/${String(member.name || '')}`,
            kind: member.kind === 'git' ? 'git' : 'dir',
            baseBranch: member.kind === 'git' ? String(member.baseBranch || '') : '',
            remote: member.kind === 'git' ? String(member.remote || '') : ''
          }))
        : [];
      const project = {
        id: 'mp-e2e-1',
        name: String(body.name || root.split('/').filter(Boolean).pop() || 'workspace-parent'),
        root,
        members,
        createdAt: '2026-12-16T10:00:00Z',
        updatedAt: '2026-12-16T10:00:00Z',
        activeTaskFolderCount: 0
      };
      state.multiRepoProjects = [project];
      await fulfillJson(route, { project }, 201);
      return;
    }
    const projectTaskFoldersMatch = pathname.match(
      /^\/multi-repo\/projects\/([^/]+)\/task-folders$/
    );
    if (projectTaskFoldersMatch && method === 'GET') {
      const projectId = decodeURIComponent(projectTaskFoldersMatch[1]);
      await multiRepoDelay(280);
      await fulfillJson(route, {
        taskFolders: state.multiRepoTasks
          .filter((folder) => folder.projectId === projectId)
          .map(multiRepoFolderView)
      });
      return;
    }
    if (projectTaskFoldersMatch && method === 'POST') {
      const projectId = decodeURIComponent(projectTaskFoldersMatch[1]);
      const body = readBody(request);
      state.multiRepoFolderCreates.push({ projectId, ...body });
      await multiRepoDelay(320);
      const project = state.multiRepoProjects.find((row) => row.id === projectId);
      if (!project) {
        await fulfillJson(route, { error: 'project not found', code: 'not_found' }, 404);
        return;
      }
      const branch = String(body.branch || '');
      const taskFolder = {
        id: 'tf-e2e-1',
        projectId,
        branch,
        path: '/state/multi/mp-e2e-1/tf-e2e-1',
        workspaceId: 'ws-multi-e2e',
        status: 'active',
        createdAt: '2026-12-16T10:05:00Z',
        updatedAt: '2026-12-16T10:05:00Z',
        releasedAt: '',
        members: project.members.map((member) => ({
          name: member.name,
          kind: member.kind,
          sourcePath: member.path,
          path: `/state/multi/mp-e2e-1/tf-e2e-1/${member.name}`,
          branch: member.kind === 'git' ? branch : '',
          baseBranch: member.baseBranch,
          baseCommit: member.kind === 'git' ? '0123456789abcdef0123456789abcdef01234567' : '',
          remote: member.remote
        }))
      };
      state.multiRepoTasks.push(taskFolder);
      project.activeTaskFolderCount = 1;
      await fulfillJson(
        route,
        {
          taskFolder,
          workspace: {
            id: 'ws-multi-e2e',
            name: `${project.name} · ${branch}`,
            path: taskFolder.path,
            projectMode: 'folder'
          }
        },
        201
      );
      return;
    }
    const projectDeleteMatch = pathname.match(/^\/multi-repo\/projects\/([^/]+)$/);
    if (projectDeleteMatch && method === 'DELETE') {
      state.multiRepoDeleteCalls += 1;
      const projectId = decodeURIComponent(projectDeleteMatch[1]);
      await multiRepoDelay(320);
      const index = state.multiRepoProjects.findIndex((row) => row.id === projectId);
      if (index < 0) {
        await fulfillJson(route, { error: 'project not found', code: 'not_found' }, 404);
        return;
      }
      const hasActive = state.multiRepoTasks.some(
        (folder) => folder.projectId === projectId && !state.multiRepoReleased
      );
      if (hasActive) {
        await fulfillJson(
          route,
          {
            error: 'project still has active Task Folders',
            code: 'project_has_active_task_folders'
          },
          409
        );
        return;
      }
      const [project] = state.multiRepoProjects.splice(index, 1);
      state.multiRepoTasks = state.multiRepoTasks.filter(
        (folder) => folder.projectId !== projectId
      );
      await fulfillJson(route, { ok: true, project });
      return;
    }
    const taskFolderMatch = pathname.match(/^\/multi-repo\/task-folders\/([^/]+)$/);
    if (taskFolderMatch && method === 'GET') {
      const folderId = decodeURIComponent(taskFolderMatch[1]);
      await multiRepoDelay(280);
      const folder = state.multiRepoTasks.find((row) => row.id === folderId);
      if (!folder) {
        await fulfillJson(route, { error: 'Task Folder not found', code: 'not_found' }, 404);
        return;
      }
      const view = multiRepoFolderView(folder);
      await fulfillJson(route, { taskFolder: view, inspect: multiRepoInspect(view) });
      return;
    }
    const taskFolderCommitMatch = pathname.match(/^\/multi-repo\/task-folders\/([^/]+)\/commit$/);
    if (taskFolderCommitMatch && method === 'POST') {
      const folderId = decodeURIComponent(taskFolderCommitMatch[1]);
      const body = readBody(request);
      state.multiRepoCommitCalls.push({ folderId, ...body });
      await multiRepoDelay(320);
      const folder = state.multiRepoTasks.find((row) => row.id === folderId);
      if (!folder) {
        await fulfillJson(route, { error: 'Task Folder not found', code: 'not_found' }, 404);
        return;
      }
      if (body.confirm !== true) {
        await fulfillJson(
          route,
          { error: 'explicit confirmation is required', code: 'confirmation_required' },
          409
        );
        return;
      }
      state.multiRepoCommitted = true;
      const view = multiRepoFolderView(folder);
      await fulfillJson(route, {
        taskFolder: view,
        results: folder.members.map((member) =>
          member.kind === 'dir'
            ? { name: member.name, kind: 'dir', committed: false, skipped: 'non_git' }
            : member.name === 'service-a'
              ? {
                  name: member.name,
                  kind: 'git',
                  committed: true,
                  sha: '1111111111111111111111111111111111111111'
                }
              : { name: member.name, kind: 'git', committed: false, skipped: 'clean' }
        ),
        inspect: multiRepoInspect(view)
      });
      return;
    }
    const taskFolderReleaseMatch = pathname.match(/^\/multi-repo\/task-folders\/([^/]+)\/release$/);
    if (taskFolderReleaseMatch && method === 'POST') {
      const folderId = decodeURIComponent(taskFolderReleaseMatch[1]);
      const body = readBody(request);
      state.multiRepoReleaseCalls.push({ folderId, ...body });
      await multiRepoDelay(320);
      const folder = state.multiRepoTasks.find((row) => row.id === folderId);
      if (!folder) {
        await fulfillJson(route, { error: 'Task Folder not found', code: 'not_found' }, 404);
        return;
      }
      if (body.confirm !== true) {
        await fulfillJson(
          route,
          { error: 'explicit confirmation is required', code: 'confirmation_required' },
          409
        );
        return;
      }
      state.multiRepoReleased = true;
      const project = state.multiRepoProjects.find((row) => row.id === folder.projectId);
      if (project) project.activeTaskFolderCount = 0;
      await fulfillJson(route, {
        taskFolder: multiRepoFolderView(folder),
        released: true,
        residual: false
      });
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
    if ((pathname === '/hosts' || pathname === '/remote/hosts') && method === 'GET') {
      await fulfillJson(route, {
        ok: true,
        hosts: [
          {
            id: 'local',
            name: '本机',
            environment: 'local',
            kind: 'local',
            transport: 'local',
            status: 'online',
            isLocal: true,
            authorized: true,
            enabled: true
          }
        ],
        remoteServer: {
          enabled: false,
          hostId: '',
          name: '',
          environment: '',
          transports: [],
          pairingEnabled: false,
          createdAt: '',
          updatedAt: ''
        },
        pendingPairings: []
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e' && method === 'GET') {
      await fulfillJson(route, { run: state.codeRun });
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
      await new Promise((resolve) => setTimeout(resolve, 240));
      const pushedAt = '2026-12-16T02:03:04Z';
      state.codeRun = {
        ...state.codeRun,
        pushedAt,
        pushConfirmedAt: pushedAt,
        pushedRemote: 'origin',
        pushedBranch: worker.branch
      };
      await fulfillJson(route, {
        ok: true,
        run: state.codeRun,
        output: 'Everything up-to-date'
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e/commit' && method === 'POST') {
      state.commitCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (state.commitCalls === 1) {
        await fulfillJson(
          route,
          {
            error: 'worktree is not frozen',
            code: 'worktree_not_frozen'
          },
          409
        );
        return;
      }
      const mergeCommit = 'fedcba9876543210fedcba9876543210fedcba98';
      state.codeRun = {
        ...state.codeRun,
        status: 'done',
        committedAt: '2026-12-16T02:01:00Z',
        mergeCommit
      };
      await fulfillJson(route, {
        ok: true,
        run: state.codeRun,
        mergeCommit
      });
      return;
    }
    if (pathname === '/code/runs/cr-e2e/pr' && method === 'POST') {
      state.prCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (state.prCalls === 1) {
        await fulfillJson(
          route,
          {
            error: 'GitHub CLI (gh) is not installed',
            code: 'gh_missing'
          },
          409
        );
        return;
      }
      const url = 'https://github.com/acme/office/pull/42';
      state.codeRun = {
        ...state.codeRun,
        prUrl: url
      };
      await fulfillJson(route, {
        ok: true,
        run: state.codeRun,
        url,
        output: url
      });
      return;
    }
    if (pathname === '/pr-watches' && method === 'GET') {
      const runId = query.get('runId') || '';
      await fulfillJson(route, {
        watches: state.prWatches.filter((watch) => watch.runId === runId)
      });
      return;
    }
    if (pathname === '/pr-watches' && method === 'POST') {
      state.prWatchCreateCalls += 1;
      const body = readBody(request);
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (state.prWatchCreateCalls === 1) {
        await fulfillJson(route, {
          error: 'PR 尚未准备好看护',
          code: 'pr_not_created'
        });
        return;
      }
      const existing = state.prWatches.find(
        (watch) => watch.runId === body.runId && watch.prUrl === body.prUrl
      );
      if (existing) {
        await fulfillJson(route, { watch: existing, existing: true });
        return;
      }
      const watch = {
        id: 'watch-e2e',
        runId: String(body.runId || ''),
        codeRunId: String(body.codeRunId || ''),
        prUrl: String(body.prUrl || ''),
        branch: worker.branch,
        enabled: true,
        createdAt: '2026-12-16T04:00:00Z',
        updatedAt: '2026-12-16T04:00:00Z',
        lastPollAt: '2026-12-16T04:00:00Z',
        polls: 2,
        commentsSeen: 1,
        lastStatus: {
          state: 'OPEN',
          mergeable: 'CONFLICTING',
          mergeStateStatus: 'DIRTY',
          reviewDecision: 'CHANGES_REQUESTED',
          checks: {
            total: 4,
            passing: 1,
            failing: 1,
            pending: 2,
            skipped: 0
          },
          failingChecks: [
            {
              name: 'lint / verify',
              status: 'COMPLETED',
              conclusion: 'FAILURE'
            }
          ],
          commentsCount: 2,
          reviewsCount: 1
        },
        lastActionAt: '',
        lastActionInfo: null,
        lastError: '',
        lastErrorCode: '',
        history: []
      };
      state.prWatches.push(watch);
      await fulfillJson(route, { watch }, 201);
      return;
    }

    const prWatchCheckMatch = pathname.match(/^\/pr-watches\/([^/]+)\/check$/);
    if (prWatchCheckMatch && method === 'POST') {
      state.prWatchCheckCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 240));
      const watchId = decodeURIComponent(prWatchCheckMatch[1]);
      const index = state.prWatches.findIndex((watch) => watch.id === watchId);
      if (index < 0) {
        await fulfillJson(route, { error: 'watch not found', code: 'not_found' }, 404);
        return;
      }
      const current = state.prWatches[index];
      if (state.prWatchCheckCalls === 1) {
        const failedWatch = {
          ...current,
          polls: Number(current.polls || 0) + 1,
          lastPollAt: '2026-12-16T04:40:00Z',
          lastError: 'mock gh read failed',
          lastErrorCode: 'gh_failed',
          updatedAt: '2026-12-16T04:40:00Z'
        };
        state.prWatches[index] = failedWatch;
        await fulfillJson(route, {
          watch: failedWatch,
          check: {
            ok: false,
            code: 'gh_failed',
            error: 'mock gh read failed'
          }
        });
        return;
      }
      const action = {
        triggered: true,
        reason: 'merge_conflict',
        messageId: 'msg-watch-e2e',
        fingerprint: 'fp-watch-e2e'
      };
      const updatedWatch = {
        ...current,
        polls: Number(current.polls || 0) + 1,
        lastPollAt: '2026-12-16T04:45:00Z',
        lastActionAt: '2026-12-16T04:45:00Z',
        lastActionInfo: action,
        lastError: '',
        lastErrorCode: '',
        updatedAt: '2026-12-16T04:45:00Z'
      };
      state.prWatches[index] = updatedWatch;
      await fulfillJson(route, {
        watch: updatedWatch,
        check: {
          ok: true,
          observed: { state: 'OPEN', mergeable: 'CONFLICTING' },
          action
        }
      });
      return;
    }

    const prWatchToggleMatch = pathname.match(/^\/pr-watches\/([^/]+)\/toggle$/);
    if (prWatchToggleMatch && method === 'POST') {
      state.prWatchToggleCalls += 1;
      const body = readBody(request);
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (state.prWatchToggleCalls === 1) {
        await fulfillJson(route, {
          error: '切换看护暂时失败',
          code: 'timeout'
        });
        return;
      }
      const watchId = decodeURIComponent(prWatchToggleMatch[1]);
      const index = state.prWatches.findIndex((watch) => watch.id === watchId);
      if (index < 0) {
        await fulfillJson(route, { error: 'watch not found', code: 'not_found' }, 404);
        return;
      }
      const updatedWatch = {
        ...state.prWatches[index],
        enabled: body.enabled === true,
        updatedAt: '2026-12-16T04:50:00Z'
      };
      state.prWatches[index] = updatedWatch;
      await fulfillJson(route, { watch: updatedWatch });
      return;
    }

    const prWatchItemMatch = pathname.match(/^\/pr-watches\/([^/]+)$/);
    if (prWatchItemMatch && method === 'GET') {
      state.prWatchGetCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (state.prWatchGetCalls === 1) {
        await fulfillJson(route, {
          error: '读取本地看护状态超时',
          code: 'timeout'
        });
        return;
      }
      const watchId = decodeURIComponent(prWatchItemMatch[1]);
      const watch = state.prWatches.find((item) => item.id === watchId);
      if (!watch) {
        await fulfillJson(route, { error: 'watch not found', code: 'not_found' }, 404);
        return;
      }
      await fulfillJson(route, { watch });
      return;
    }
    if (prWatchItemMatch && method === 'DELETE') {
      state.prWatchDeleteCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 240));
      if (state.prWatchDeleteCalls === 1) {
        await fulfillJson(route, {
          ok: false,
          removed: false,
          error: '停止看护暂时失败',
          code: 'timeout'
        });
        return;
      }
      const watchId = decodeURIComponent(prWatchItemMatch[1]);
      const index = state.prWatches.findIndex((watch) => watch.id === watchId);
      if (index < 0) {
        await fulfillJson(route, { error: 'watch not found', code: 'not_found' }, 404);
        return;
      }
      state.prWatches.splice(index, 1);
      await fulfillJson(route, { ok: true, removed: true });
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

function parseCssTimes(value) {
  return String(value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parsed = Number.parseFloat(entry);
      if (!Number.isFinite(parsed)) return Number.POSITIVE_INFINITY;
      if (entry.endsWith('ms')) return parsed;
      if (entry.endsWith('s')) return parsed * 1000;
      return Number.POSITIVE_INFINITY;
    });
}

async function runChecks(page, baseUrl, state, artifactDir) {
  const failures = [];
  const consoleErrors = [];
  const pageErrors = [];
  const requestedUrls = [];

  page.on('pageerror', (error) => {
    pageErrors.push(error instanceof Error ? error.message : String(error));
  });
  page.on('request', (request) => {
    requestedUrls.push(request.url());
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

  await page.goto(`${baseUrl}?legacy=1`, { waitUntil: 'domcontentloaded', timeout: 30_000 });

  await checkTestIds(page, [
    'workspace-shell',
    'workspace-sidebar',
    'workspace-header',
    'live-workspace-band',
    'session-stream',
    'composer',
    'inspector',
    'workspace-statusbar'
  ]);

  const deferredAssetPattern =
    /\/assets\/(?:NewRunModal|RemoteHostsModal|MailboxModal|MultiRepoModal|NeedsYouInbox|CommandPalette|RemoveRunDialog|HealthPanel|ChangesPane|GoalPanel|CheckpointsPanel)-[^/]+\.(?:js|css)(?:\?|$)/;
  const newRunAssetPattern = /\/assets\/NewRunModal-[^/]+\.js(?:\?|$)/;

  await check('首屏不预加载弹窗与非活动 Inspector 面板', async () => {
    const loaded = requestedUrls.filter((url) => deferredAssetPattern.test(url));
    assert.deepEqual(loaded, [], `首屏提前请求了懒加载资源：${loaded.join(', ')}`);
  });

  await check('Skip link 首 Tab 可见并跳转到主内容', async () => {
    await page.evaluate(() => {
      if (globalThis.document.activeElement instanceof globalThis.HTMLElement) {
        globalThis.document.activeElement.blur();
      }
    });
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const link = globalThis.document.querySelector('.ao-skip-link');
      const active = globalThis.document.activeElement;
      if (
        !(link instanceof globalThis.HTMLElement) ||
        !(active instanceof globalThis.HTMLElement)
      ) {
        return null;
      }
      const rect = link.getBoundingClientRect();
      const style = globalThis.getComputedStyle(link);
      return {
        isSkipLink: active === link,
        text: link.textContent?.trim() || '',
        width: rect.width,
        height: rect.height,
        top: rect.top,
        left: rect.left,
        right: rect.right,
        viewportWidth: globalThis.window.innerWidth,
        clipPath: style.clipPath,
        background: style.backgroundColor,
        color: style.color,
        boxShadow: style.boxShadow
      };
    });
    assert.ok(focus, '未找到 skip link 或当前焦点');
    assert.equal(focus.isSkipLink, true, '第一次 Tab 未聚焦 skip link');
    assert.equal(focus.text, '跳到主要内容');
    assert.ok(
      focus.width > 1 &&
        focus.height >= 36 &&
        focus.top >= 0 &&
        focus.left >= 0 &&
        focus.right <= focus.viewportWidth + 1 &&
        focus.clipPath === 'none',
      `skip link 焦点态不可见或越界：${JSON.stringify(focus)}`
    );
    assert.notEqual(focus.boxShadow, 'none');

    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () =>
        globalThis.location.hash === '#ao-main-content' &&
        globalThis.document.activeElement?.id === 'ao-main-content',
      undefined,
      { timeout: 3000 }
    );
    await page.evaluate(() => {
      globalThis.history.replaceState(
        null,
        '',
        `${globalThis.location.pathname}${globalThis.location.search}`
      );
      const main = globalThis.document.getElementById('ao-main-content');
      if (main instanceof globalThis.HTMLElement) main.blur();
    });
  });

  await check('Reduced motion 覆盖动画与过渡', async () => {
    async function readMotion() {
      return page.evaluate(() => {
        const probe = globalThis.document.createElement('span');
        probe.className = 'ao-spinner';
        probe.style.position = 'fixed';
        probe.style.pointerEvents = 'none';
        probe.style.visibility = 'hidden';
        globalThis.document.body.appendChild(probe);
        const button = globalThis.document.querySelector('.ao-sidebar-new');
        const spinnerStyle = globalThis.getComputedStyle(probe);
        const buttonStyle = button ? globalThis.getComputedStyle(button) : null;
        const result = {
          animationDuration: spinnerStyle.animationDuration,
          animationIterationCount: spinnerStyle.animationIterationCount,
          transitionDuration: buttonStyle?.transitionDuration || '',
          scrollBehavior: globalThis.getComputedStyle(globalThis.document.documentElement)
            .scrollBehavior
        };
        probe.remove();
        return result;
      });
    }

    try {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const normal = await readMotion();
      assert.ok(
        parseCssTimes(normal.animationDuration).some((duration) => duration > 0.01),
        `正常模式缺少动画：${JSON.stringify(normal)}`
      );
      assert.notEqual(normal.animationIterationCount, '1');
      assert.ok(
        parseCssTimes(normal.transitionDuration).some((duration) => duration > 0.01),
        `正常模式缺少过渡：${JSON.stringify(normal)}`
      );

      await page.emulateMedia({ reducedMotion: 'reduce' });
      const reduced = await readMotion();
      assert.ok(
        parseCssTimes(reduced.animationDuration).every((duration) => duration <= 0.01),
        `reduced motion 动画时长未降低：${JSON.stringify(reduced)}`
      );
      assert.equal(reduced.animationIterationCount, '1');
      assert.ok(
        parseCssTimes(reduced.transitionDuration).every((duration) => duration <= 0.01),
        `reduced motion 过渡时长未降低：${JSON.stringify(reduced)}`
      );
      assert.equal(reduced.scrollBehavior, 'auto');
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
  });

  await check('实时状态带：实时同步、会话计时、任务进度与任务动态', async () => {
    const band = page.getByTestId('live-workspace-band');
    await band.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(
      (await page.getByTestId('live-sync-label').textContent()) || '',
      /实时同步|轮询同步|正在连接|重连中|连接异常/
    );
    assert.match(
      (await page.getByTestId('live-session-timer-value').textContent()) || '',
      /^(?:\d+天 )?(?:\d{2}:){1,2}\d{2}$/
    );
    const percentText = (await page.getByTestId('live-progress-percent').textContent()) || '';
    assert.match(percentText, /^\d+%$/);
    const bar = page.getByRole('progressbar', { name: '任务进度' });
    assert.equal(await bar.getAttribute('aria-valuenow'), String(Number.parseInt(percentText, 10)));
    assert.ok(((await bar.getAttribute('aria-valuetext')) || '').startsWith('任务进度'));
    await page.getByTestId('live-activity-toggle').click();
    const panel = page.getByTestId('live-activity-panel');
    await panel.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await panel.textContent()) || '', /共 \d+ 条 · 实时更新/);
    await page.getByTestId('live-activity-toggle').click();
    await panel.waitFor({ state: 'hidden', timeout: 5000 });
  });

  const desktopScreenshot = path.join(artifactDir, 'desktop-1440.png');
  const mobileScreenshot = path.join(artifactDir, 'mobile-390.png');
  const createPrScreenshot = path.join(artifactDir, 'create-pr-success.png');
  const mobileCreatePrScreenshot = path.join(artifactDir, 'create-pr-mobile-390.png');
  const prWatchScreenshot = path.join(artifactDir, 'pr-watch-success.png');
  const mobilePrWatchScreenshot = path.join(artifactDir, 'pr-watch-mobile-390.png');
  const removeRunScreenshot = path.join(artifactDir, 'remove-run-dialog-390.png');
  const multiRepoDesktopScreenshot = path.join(artifactDir, 'multi-repo-desktop-1440.png');
  const multiRepoMobileScreenshot = path.join(artifactDir, 'multi-repo-modal-390.png');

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

  await check('CodeRunActions 提交 / Push / 创建 PR 四态闭环', async () => {
    const inspector = page.getByTestId('inspector');
    const changes = inspector.getByTestId('changes-pane');
    const status = changes.getByTestId('code-run-status');
    await status.waitFor({ state: 'visible', timeout: 10_000 });
    assert.match((await status.textContent()) || '', /等待审批/);
    assert.match((await status.textContent()) || '', /待审核提交/);

    const commitButton = changes.getByTestId('code-run-commit');
    await commitButton.waitFor({ state: 'visible', timeout: 5000 });
    await commitButton.click();
    let commitModal = page.getByTestId('code-run-commit-modal');
    await commitModal.waitFor({ state: 'visible', timeout: 5000 });
    const commitCallsBeforeCancel = state.commitCalls;
    await commitModal.getByTestId('code-run-commit-cancel').click();
    await commitModal.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.commitCalls, commitCallsBeforeCancel);

    await commitButton.click();
    commitModal = page.getByTestId('code-run-commit-modal');
    const firstCommitResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/code/runs/cr-e2e/commit';
    });
    await commitModal.getByTestId('code-run-commit-confirm').click();
    const commitBusy = commitModal.getByRole('button', { name: '提交中…', exact: true });
    await commitBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await commitBusy.isDisabled(), true, '提交处理中按钮未禁用');
    assert.equal(await commitBusy.getAttribute('aria-busy'), 'true');
    assert.equal(await commitModal.getByTestId('code-run-commit-cancel').isDisabled(), true);
    assert.equal((await firstCommitResponse).status(), 409);

    const commitError = commitModal.getByTestId('code-run-action-error');
    await commitError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await commitError.textContent()) || '', /工作区尚未冻结/);
    assert.match((await commitError.textContent()) || '', /worktree_not_frozen/);
    const retryCommit = commitModal.getByTestId('code-run-commit-confirm');
    assert.equal(await retryCommit.isDisabled(), false, '提交失败后未恢复重试');
    assert.match((await retryCommit.textContent()) || '', /确认提交/);

    const secondCommitResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/code/runs/cr-e2e/commit';
    });
    await retryCommit.click();
    await commitModal
      .getByRole('button', { name: '提交中…', exact: true })
      .waitFor({ state: 'visible', timeout: 2000 });
    assert.equal((await secondCommitResponse).status(), 200);
    const commitResult = commitModal.getByTestId('code-run-commit-result');
    await commitResult.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await commitResult.textContent()) || '', /提交成功/);
    assert.match((await commitResult.textContent()) || '', /fedcba9/);
    await commitModal.getByTestId('code-run-commit-cancel').click();
    await commitModal.waitFor({ state: 'hidden', timeout: 5000 });

    const codeRunPush = changes.getByTestId('code-run-push');
    await codeRunPush.waitFor({ state: 'visible', timeout: 5000 });
    await codeRunPush.click();
    const pushModal = page.getByTestId('push-confirm');
    await pushModal.waitFor({ state: 'visible', timeout: 5000 });
    const pushResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/code/runs/cr-e2e/push';
    });
    await pushModal.getByTestId('confirm-push').click();
    const pushBusy = pushModal.getByRole('button', { name: '推送中…', exact: true });
    await pushBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await pushBusy.isDisabled(), true, 'Push 处理中按钮未禁用');
    assert.equal((await pushResponse).status(), 200);
    await pushModal.getByTestId('push-success').waitFor({ state: 'visible', timeout: 5000 });
    await pushModal.getByRole('button', { name: '取消', exact: true }).click();
    await pushModal.waitFor({ state: 'hidden', timeout: 5000 });

    const openPr = changes.getByTestId('code-run-open-pr');
    await openPr.waitFor({ state: 'visible', timeout: 5000 });
    await openPr.click();
    const prModal = page.getByTestId('create-pr-modal');
    await prModal.waitFor({ state: 'visible', timeout: 5000 });
    const titleInput = prModal.getByTestId('pr-title-input');
    const bodyInput = prModal.getByTestId('pr-body-input');
    const baseInput = prModal.getByTestId('pr-base-input');
    assert.match(await titleInput.inputValue(), /实现审阅提交与 PR 闭环/);
    assert.match(await bodyInput.inputValue(), /Run: `cr-e2e`/);
    const prCallsBeforeValidation = state.prCalls;
    await titleInput.fill('');
    await prModal.getByTestId('pr-submit').click();
    const validationError = prModal.getByTestId('pr-error');
    await validationError.waitFor({ state: 'visible', timeout: 2000 });
    assert.match((await validationError.textContent()) || '', /PR 标题不能为空/);
    assert.equal(state.prCalls, prCallsBeforeValidation);

    await titleInput.fill('E2E 审阅闭环 PR');
    await bodyInput.fill('通过真实浏览器创建 PR');
    await baseInput.fill('main');
    await prModal.getByTestId('pr-draft-checkbox').check();
    const firstPrResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/code/runs/cr-e2e/pr';
    });
    await prModal.getByTestId('pr-submit').click();
    const prBusy = prModal.getByRole('button', { name: '创建中…', exact: true });
    await prBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await prBusy.isDisabled(), true, '创建 PR 处理中按钮未禁用');
    assert.equal(await prBusy.getAttribute('aria-busy'), 'true');
    assert.equal((await firstPrResponse).status(), 409);
    const prError = prModal.getByTestId('pr-error');
    await prError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await prError.textContent()) || '', /未检测到 GitHub CLI/);
    assert.equal(await titleInput.inputValue(), 'E2E 审阅闭环 PR');
    assert.equal(await bodyInput.inputValue(), '通过真实浏览器创建 PR');
    assert.equal(await baseInput.inputValue(), 'main');
    assert.equal(await prModal.getByTestId('pr-draft-checkbox').isChecked(), true);
    assert.equal(await prModal.getByTestId('pr-submit').isDisabled(), false);

    const secondPrResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/code/runs/cr-e2e/pr';
    });
    await prModal.getByTestId('pr-submit').click();
    await prModal
      .getByRole('button', { name: '创建中…', exact: true })
      .waitFor({ state: 'visible', timeout: 2000 });
    assert.equal((await secondPrResponse).status(), 200);
    const prSuccess = prModal.getByTestId('pr-success');
    await prSuccess.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await prSuccess.textContent()) || '', /PR 已创建/);
    const resultLink = prModal.getByTestId('pr-result-link');
    assert.equal(await resultLink.getAttribute('href'), 'https://github.com/acme/office/pull/42');
    assert.equal(await resultLink.getAttribute('target'), '_blank');
    assert.equal(await resultLink.getAttribute('rel'), 'noopener noreferrer');
    await page.screenshot({ path: createPrScreenshot, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
    const prModalMetrics = await prModal.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        viewportWidth: globalThis.window.innerWidth,
        left: rect.left,
        right: rect.right,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth
      };
    });
    assert.ok(
      prModalMetrics.left >= 0 && prModalMetrics.right <= prModalMetrics.viewportWidth + 1,
      `390px PR 弹窗超出视口：${JSON.stringify(prModalMetrics)}`
    );
    assert.ok(
      prModalMetrics.scrollWidth <= prModalMetrics.clientWidth + 1,
      `390px PR 弹窗内部横向溢出：${JSON.stringify(prModalMetrics)}`
    );
    await page.screenshot({ path: mobileCreatePrScreenshot, fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await prModal.getByTestId('pr-cancel').click();
    await prModal.waitFor({ state: 'hidden', timeout: 5000 });

    const prLink = changes.getByTestId('code-run-pr-link');
    await prLink.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await prLink.getAttribute('href'), 'https://github.com/acme/office/pull/42');
    assert.match((await prLink.textContent()) || '', /在 GitHub 查看 PR/);
    assert.equal(await changes.getByTestId('code-run-open-pr').count(), 0);
    assert.equal(state.commitCalls, 2);
    assert.equal(state.prCalls, 2);
  });

  await check('PR 看护开启、检查、刷新、暂停恢复与停止闭环', async () => {
    const inspector = page.getByTestId('inspector');
    const changes = inspector.getByTestId('changes-pane');
    const panel = changes.getByTestId('pr-watch-panel');
    await panel.waitFor({ state: 'visible', timeout: 5000 });
    const start = panel.getByTestId('pr-watch-start');
    await start.waitFor({ state: 'visible', timeout: 5000 });

    await start.click();
    const createBusy = panel.getByRole('button', { name: '开启中…', exact: true });
    await createBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await createBusy.isDisabled(), true, '开启看护处理中按钮未禁用');
    assert.equal(await createBusy.getAttribute('aria-busy'), 'true');
    const createError = panel.getByTestId('pr-watch-error');
    await createError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await createError.textContent()) || '', /PR 尚未创建/);
    assert.match((await createError.textContent()) || '', /pr_not_created/);
    assert.equal(await panel.getByTestId('pr-watch-card').count(), 0);
    assert.equal(state.prWatchCreateCalls, 1);

    const createResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.pathname === '/pr-watches';
    });
    await panel.getByTestId('pr-watch-start').click();
    await panel
      .getByRole('button', { name: '开启中…', exact: true })
      .waitFor({ state: 'visible', timeout: 2000 });
    assert.equal((await createResponse).status(), 201);
    const card = panel.getByTestId('pr-watch-card');
    await card.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await card.getAttribute('data-watch-id'), 'watch-e2e');
    assert.equal(await card.getAttribute('data-enabled'), 'true');
    const createdText = (await card.textContent()) || '';
    assert.match(createdText, /看护中/);
    assert.match(createdText, /存在合并冲突/);
    assert.match(createdText, /要求修改/);
    assert.match(createdText, /总计 4/);
    assert.match(createdText, /lint \/ verify/);
    assert.equal(state.prWatches.length, 1);
    assert.equal(state.prWatches[0]?.runId, 'run-e2e');
    assert.equal(state.prWatches[0]?.codeRunId, 'cr-e2e');
    assert.equal(state.prWatches[0]?.prUrl, 'https://github.com/acme/office/pull/42');

    await panel.getByTestId('pr-watch-check').click();
    const checkBusy = panel.getByRole('button', { name: '检查中…', exact: true });
    await checkBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await checkBusy.isDisabled(), true, '立即检查处理中按钮未禁用');
    assert.equal(await checkBusy.getAttribute('aria-busy'), 'true');
    const checkError = panel.getByTestId('pr-watch-error');
    await checkError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await checkError.textContent()) || '', /读取 PR 状态失败/);
    assert.match((await checkError.textContent()) || '', /mock gh read failed/);
    assert.equal(await panel.getByTestId('pr-watch-card').count(), 1);

    const checkResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'POST' && url.pathname === '/pr-watches/watch-e2e/check'
      );
    });
    await panel.getByTestId('pr-watch-check').click();
    await panel
      .getByRole('button', { name: '检查中…', exact: true })
      .waitFor({ state: 'visible', timeout: 2000 });
    assert.equal((await checkResponse).status(), 200);
    const checkNotice = panel.getByTestId('pr-watch-notice');
    await checkNotice.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await checkNotice.textContent()) || '', /已通知协调者/);
    assert.match((await checkNotice.textContent()) || '', /PR 存在合并冲突/);
    assert.equal(await panel.getByTestId('pr-watch-error').count(), 0);
    assert.equal(state.prWatchCheckCalls, 2);
    await card.screenshot({ path: prWatchScreenshot });

    await panel.getByTestId('pr-watch-refresh').click();
    const refreshBusy = panel.getByRole('button', { name: '刷新中…', exact: true });
    await refreshBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await refreshBusy.isDisabled(), true, '刷新状态处理中按钮未禁用');
    const refreshError = panel.getByTestId('pr-watch-error');
    await refreshError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await refreshError.textContent()) || '', /请求超时/);
    assert.equal(await panel.getByTestId('pr-watch-card').count(), 1);

    await panel.getByTestId('pr-watch-refresh').click();
    await panel
      .getByTestId('pr-watch-notice')
      .filter({ hasText: '已更新 PR 看护状态' })
      .waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(state.prWatchGetCalls, 2);
    assert.equal(state.prWatchCheckCalls, 2, '刷新状态不应触发远端检查');

    await page.setViewportSize({ width: 390, height: 844 });
    const openInspector = page
      .getByTestId('workspace-header')
      .getByRole('button', { name: '打开审查面板' });
    if (await openInspector.isVisible().catch(() => false)) {
      await openInspector.click();
    }
    await panel.waitFor({ state: 'visible', timeout: 5000 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
    const watchMobileMetrics = await panel.evaluate((element) => {
      const watchCard = element.querySelector('[data-testid="pr-watch-card"]');
      if (!watchCard) return null;
      const rect = watchCard.getBoundingClientRect();
      const buttons = Array.from(watchCard.querySelectorAll('.ao-pr-watch__actions button')).map(
        (button) => button.getBoundingClientRect().height
      );
      return {
        viewportWidth: globalThis.window.innerWidth,
        left: rect.left,
        right: rect.right,
        clientWidth: watchCard.clientWidth,
        scrollWidth: watchCard.scrollWidth,
        buttonHeights: buttons,
        documentScrollWidth: globalThis.document.documentElement.scrollWidth
      };
    });
    assert.ok(watchMobileMetrics, '390px 下未找到 PR 看护卡片');
    assert.ok(
      watchMobileMetrics.left >= -1 &&
        watchMobileMetrics.right <= watchMobileMetrics.viewportWidth + 1,
      `390px PR 看护卡片超出视口：${JSON.stringify(watchMobileMetrics)}`
    );
    assert.ok(
      watchMobileMetrics.scrollWidth <= watchMobileMetrics.clientWidth + 1,
      `390px PR 看护卡片内部横向溢出：${JSON.stringify(watchMobileMetrics)}`
    );
    assert.ok(
      watchMobileMetrics.documentScrollWidth <= watchMobileMetrics.viewportWidth + 1,
      `390px PR 看护导致页面横向溢出：${JSON.stringify(watchMobileMetrics)}`
    );
    assert.equal(watchMobileMetrics.buttonHeights.length, 4);
    assert.ok(
      watchMobileMetrics.buttonHeights.every((height) => height >= 39.5),
      `390px PR 看护按钮高度不足 40px：${JSON.stringify(watchMobileMetrics.buttonHeights)}`
    );
    await card.screenshot({ path: mobilePrWatchScreenshot });
    const closeMobileInspector = page
      .getByTestId('inspector-slot')
      .getByRole('button', { name: '关闭审查面板' })
      .last();
    if (await closeMobileInspector.isVisible().catch(() => false)) {
      await closeMobileInspector.click();
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
    await panel.waitFor({ state: 'visible', timeout: 5000 });

    await panel.getByTestId('pr-watch-toggle').click();
    const pauseBusy = panel.getByRole('button', { name: '暂停中…', exact: true });
    await pauseBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await pauseBusy.isDisabled(), true, '暂停看护处理中按钮未禁用');
    const toggleError = panel.getByTestId('pr-watch-error');
    await toggleError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await toggleError.textContent()) || '', /请求超时/);
    assert.equal(await panel.getByTestId('pr-watch-card').getAttribute('data-enabled'), 'true');

    const pauseResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'POST' && url.pathname === '/pr-watches/watch-e2e/toggle'
      );
    });
    await panel.getByTestId('pr-watch-toggle').click();
    assert.equal((await pauseResponse).status(), 200);
    await page.waitForFunction(
      () =>
        globalThis.document
          .querySelector('[data-testid="pr-watch-card"]')
          ?.getAttribute('data-enabled') === 'false',
      undefined,
      { timeout: 5000 }
    );
    assert.match((await panel.getByTestId('pr-watch-card').textContent()) || '', /已暂停/);
    assert.match((await panel.getByTestId('pr-watch-toggle').textContent()) || '', /恢复看护/);

    const restoreResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'POST' && url.pathname === '/pr-watches/watch-e2e/toggle'
      );
    });
    await panel.getByTestId('pr-watch-toggle').click();
    assert.equal((await restoreResponse).status(), 200);
    await page.waitForFunction(
      () =>
        globalThis.document
          .querySelector('[data-testid="pr-watch-card"]')
          ?.getAttribute('data-enabled') === 'true',
      undefined,
      { timeout: 5000 }
    );
    assert.match((await panel.getByTestId('pr-watch-notice').textContent()) || '', /已恢复/);
    assert.equal(state.prWatchToggleCalls, 3);

    await panel.getByTestId('pr-watch-delete').click();
    const confirmation = panel.getByTestId('pr-watch-delete-confirmation');
    await confirmation.waitFor({ state: 'visible', timeout: 5000 });
    await panel.getByTestId('pr-watch-delete-cancel').click();
    await confirmation.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(state.prWatchDeleteCalls, 0);
    assert.equal(await panel.getByTestId('pr-watch-card').count(), 1);

    await panel.getByTestId('pr-watch-delete').click();
    await panel.getByTestId('pr-watch-delete-confirm').click();
    const deleteBusy = panel.getByRole('button', { name: '停止中…', exact: true });
    await deleteBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await deleteBusy.isDisabled(), true, '停止看护处理中按钮未禁用');
    assert.equal(await deleteBusy.getAttribute('aria-busy'), 'true');
    const deleteError = panel.getByTestId('pr-watch-error');
    await deleteError.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await deleteError.textContent()) || '', /请求超时/);
    assert.equal(await panel.getByTestId('pr-watch-card').count(), 1);
    assert.equal(await panel.getByTestId('pr-watch-delete-confirm').isDisabled(), false);

    const deleteResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'DELETE' && url.pathname === '/pr-watches/watch-e2e';
    });
    await panel.getByTestId('pr-watch-delete-confirm').click();
    assert.equal((await deleteResponse).status(), 200);
    await panel.getByTestId('pr-watch-start').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await panel.getByTestId('pr-watch-card').count(), 0);
    assert.match((await panel.getByTestId('pr-watch-notice').textContent()) || '', /已停止/);
    assert.equal(state.prWatchDeleteCalls, 2);
    assert.equal(state.prWatches.length, 0);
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
    assert.ok(
      requestedUrls.some((url) => newRunAssetPattern.test(url)),
      '首次打开新建运行弹窗时未按需请求 NewRunModal chunk'
    );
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

  await check('多宽度顶栏与更多菜单无横向越界', async () => {
    const closeInspector = page
      .getByTestId('inspector-slot')
      .getByRole('button', { name: '关闭审查面板' })
      .last();
    if (await closeInspector.isVisible().catch(() => false)) {
      await closeInspector.click();
    }

    const responsiveWidths = [1280, 1024, 820, 768, 560, 390, 350];
    const header = page.getByTestId('workspace-header');
    for (const width of responsiveWidths) {
      await page.setViewportSize({ width, height: width <= 420 ? 844 : 1000 });
      await page.evaluate(async () => {
        await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
        await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      });

      const layout = await page.evaluate(() => {
        const headerElement = globalThis.document.querySelector('[data-testid="workspace-header"]');
        const actions = headerElement?.querySelector('.ao-header-actions');
        const title = headerElement?.querySelector('.ao-header-title');
        if (!headerElement || !actions || !title) return null;
        const headerRect = headerElement.getBoundingClientRect();
        const actionsRect = actions.getBoundingClientRect();
        const titleRect = title.getBoundingClientRect();
        const controls = Array.from(
          actions.querySelectorAll(
            ':scope > a, :scope > button, :scope > .ao-header-overflow > button'
          )
        ).filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        return {
          innerWidth: globalThis.window.innerWidth,
          documentScrollWidth: globalThis.document.documentElement.scrollWidth,
          bodyScrollWidth: globalThis.document.body.scrollWidth,
          headerRight: headerRect.right,
          actionsRight: actionsRect.right,
          controlsOutside: controls.filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.left < -1 || rect.right > globalThis.window.innerWidth + 1;
          }).length,
          titleOccluded:
            globalThis.getComputedStyle(title).display !== 'none' &&
            actionsRect.left < titleRect.right - 1
        };
      });
      assert.ok(layout, `${width}px 缺少顶栏布局节点`);
      assert.equal(layout.innerWidth, width);
      assert.ok(
        layout.documentScrollWidth <= width + 1 && layout.bodyScrollWidth <= width + 1,
        `${width}px 页面横向溢出：${JSON.stringify(layout)}`
      );
      assert.ok(
        layout.actionsRight <= layout.headerRight + 1 &&
          layout.controlsOutside === 0 &&
          !layout.titleOccluded,
        `${width}px 顶栏操作区越界或遮挡标题：${JSON.stringify(layout)}`
      );

      await header.getByRole('button', { name: '更多操作' }).click();
      const menu = page.getByRole('menu', { name: '更多操作' });
      await menu.waitFor({ state: 'visible', timeout: 5000 });
      const menuMetrics = await menu.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const items = Array.from(element.querySelectorAll('[role="menuitem"]')).map((item) =>
          item.getBoundingClientRect()
        );
        return {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          viewportWidth: globalThis.window.innerWidth,
          viewportHeight: globalThis.window.innerHeight,
          actionsOutside: items.filter(
            (item) =>
              item.left < -1 ||
              item.right > globalThis.window.innerWidth + 1 ||
              item.bottom > globalThis.window.innerHeight + 1
          ).length
        };
      });
      assert.ok(
        menuMetrics.left >= -1 &&
          menuMetrics.right <= menuMetrics.viewportWidth + 1 &&
          menuMetrics.top >= -1 &&
          menuMetrics.bottom <= menuMetrics.viewportHeight + 1 &&
          menuMetrics.actionsOutside === 0,
        `${width}px 更多菜单超出视口：${JSON.stringify(menuMetrics)}`
      );
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden', timeout: 5000 });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
  });

  await check('多仓 Task Folder 弹窗真实交互闭环', async () => {
    const header = page.getByTestId('workspace-header');
    await header.getByRole('button', { name: '更多操作' }).click();
    const menu = page.getByRole('menu', { name: '更多操作' });
    const multiRepoItem = menu.getByTestId('open-multi-repo');
    await multiRepoItem.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal((await multiRepoItem.textContent())?.trim(), '多仓 Task Folder…');
    await multiRepoItem.click();

    const modal = page.getByTestId('multi-repo-modal');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await modal.getByRole('heading', { name: '多仓 Task Folder' }).isVisible(), true);
    assert.equal(await modal.getAttribute('aria-modal'), 'true');
    await modal
      .getByTestId('multi-repo-projects-loading')
      .waitFor({ state: 'visible', timeout: 2000 });
    await modal
      .getByTestId('multi-repo-projects-empty')
      .waitFor({ state: 'visible', timeout: 5000 });

    await modal.getByTestId('multi-repo-scan').click();
    const scanError = modal.getByTestId('multi-repo-scan-error');
    await scanError.waitFor({ state: 'visible', timeout: 2000 });
    assert.match((await scanError.textContent()) || '', /请输入多仓父目录绝对路径/);

    await modal.getByTestId('multi-repo-root-input').fill('/workspace-parent');
    await modal.getByTestId('multi-repo-scan').click();
    const scanBusy = modal.getByRole('button', { name: '扫描中…', exact: true });
    await scanBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await scanBusy.isDisabled(), true);
    assert.equal(await scanBusy.getAttribute('aria-busy'), 'true');

    const memberOptions = modal.getByTestId('multi-repo-member-option');
    await memberOptions.first().waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await memberOptions.count(), 3);
    const optionA = modal.locator(
      '[data-testid="multi-repo-member-option"][data-member-name="service-a"]'
    );
    const optionB = modal.locator(
      '[data-testid="multi-repo-member-option"][data-member-name="service-b"]'
    );
    const optionDir = modal.locator(
      '[data-testid="multi-repo-member-option"][data-member-name="shared-docs"]'
    );
    assert.equal(await optionA.getByRole('checkbox').isChecked(), true);
    assert.equal(await optionB.getByRole('checkbox').isChecked(), true);
    assert.equal(await optionDir.getByRole('checkbox').isChecked(), false);
    assert.equal(
      await optionA.getByTestId('multi-repo-base-branch-service-a').inputValue(),
      'main'
    );
    await optionB.getByRole('checkbox').uncheck();
    await optionDir.getByRole('checkbox').check();
    await modal.getByTestId('multi-repo-project-name').fill('e2e-multi');

    await modal.getByTestId('multi-repo-create-project').click();
    const createProjectBusy = modal.getByRole('button', {
      name: '创建中…',
      exact: true
    });
    await createProjectBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await createProjectBusy.isDisabled(), true);
    assert.equal(await createProjectBusy.getAttribute('aria-busy'), 'true');

    const projectItem = modal.getByTestId('multi-repo-project-item');
    await projectItem.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await projectItem.getAttribute('data-project-id'), 'mp-e2e-1');
    assert.match((await projectItem.getAttribute('class')) || '', /is-active/);
    assert.equal(await modal.getByTestId('multi-repo-member-option').count(), 0);
    assert.equal(state.multiRepoProjectCreates.length, 1);
    assert.deepEqual(
      state.multiRepoProjectCreates[0].members.map((member) => member.name),
      ['service-a', 'shared-docs']
    );
    const directoryPayload = state.multiRepoProjectCreates[0].members.find(
      (member) => member.name === 'shared-docs'
    );
    assert.equal('baseBranch' in directoryPayload, false);
    assert.equal('remote' in directoryPayload, false);

    await modal
      .getByTestId('multi-repo-task-folders-empty')
      .waitFor({ state: 'visible', timeout: 5000 });
    await modal.getByTestId('multi-repo-create-folder').click();
    const folderError = modal.getByTestId('multi-repo-folder-error');
    await folderError.waitFor({ state: 'visible', timeout: 2000 });
    assert.match((await folderError.textContent()) || '', /请输入分支名/);

    await modal.getByTestId('multi-repo-branch-input').fill('feature/e2e-multi');
    await modal.getByTestId('multi-repo-create-folder').click();
    const createFolderBusy = modal.getByRole('button', {
      name: '创建中…',
      exact: true
    });
    await createFolderBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await createFolderBusy.isDisabled(), true);
    assert.equal(await createFolderBusy.getAttribute('aria-busy'), 'true');

    const folderSuccess = modal.getByTestId('multi-repo-folder-success');
    await folderSuccess.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await folderSuccess.getAttribute('data-workspace-id'), 'ws-multi-e2e');
    assert.match(
      (await folderSuccess.textContent()) || '',
      /已注册为文件夹项目：e2e-multi · feature\/e2e-multi，可在新建运行中选择/
    );
    const folderItem = modal.getByTestId('multi-repo-task-folder-item');
    await folderItem.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await folderItem.getAttribute('data-folder-id'), 'tf-e2e-1');
    assert.match((await folderItem.getAttribute('class')) || '', /is-active/);

    const memberA = modal.locator(
      '[data-testid="multi-repo-inspect-member"][data-member-name="service-a"]'
    );
    await memberA.waitFor({ state: 'visible', timeout: 10_000 });
    assert.match((await memberA.textContent()) || '', /有未提交改动 1/);
    assert.match((await memberA.textContent()) || '', /领先 2 个提交/);
    assert.match((await memberA.textContent()) || '', /README\.md/);

    const commitButton = modal.getByTestId('multi-repo-commit');
    await commitButton.click();
    const commitPanel = modal.getByTestId('multi-repo-commit-panel');
    await commitPanel.waitFor({ state: 'visible', timeout: 5000 });
    const commitMessage = modal.getByTestId('multi-repo-commit-message');
    assert.equal(await commitMessage.inputValue(), 'Multi-repo task: feature/e2e-multi');
    await modal.getByTestId('multi-repo-commit-cancel').click();
    await commitPanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.multiRepoCommitCalls.length, 0);

    await commitButton.click();
    await commitMessage.fill('');
    await modal.getByTestId('multi-repo-commit-confirm').click();
    await modal
      .getByTestId('multi-repo-commit-message-error')
      .waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(state.multiRepoCommitCalls.length, 0);
    await commitMessage.fill('E2E 多仓提交');
    await modal.getByTestId('multi-repo-commit-confirm').click();
    const commitBusy = modal.getByRole('button', { name: '提交中…', exact: true });
    await commitBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await commitBusy.isDisabled(), true);
    assert.equal(await commitBusy.getAttribute('aria-busy'), 'true');

    const commitResult = modal.getByTestId('multi-repo-commit-result');
    await commitResult.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await commitResult.textContent()) || '', /已提交 1111111/);
    assert.match((await commitResult.textContent()) || '', /已跳过：非 Git/);
    assert.deepEqual(state.multiRepoCommitCalls[0], {
      folderId: 'tf-e2e-1',
      message: 'E2E 多仓提交',
      confirm: true
    });
    await page.waitForFunction(
      () => {
        const member = globalThis.document.querySelector(
          '[data-testid="multi-repo-inspect-member"][data-member-name="service-a"]'
        );
        return Boolean(member?.textContent?.includes('干净'));
      },
      undefined,
      { timeout: 5000 }
    );
    await page.waitForFunction(
      () => {
        const refresh = globalThis.document.querySelector('[data-testid="multi-repo-refresh"]');
        return Boolean(refresh && refresh.getAttribute('aria-busy') !== 'true');
      },
      undefined,
      { timeout: 5000 }
    );

    await modal.locator('.ao-multi-body').evaluate((element) => {
      element.scrollTop = 0;
    });
    const mobileMetrics = await modal.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        viewportWidth: globalThis.window.innerWidth,
        left: rect.left,
        right: rect.right,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        documentScrollWidth: globalThis.document.documentElement.scrollWidth
      };
    });
    assert.ok(
      mobileMetrics.left >= -1 && mobileMetrics.right <= mobileMetrics.viewportWidth + 1,
      `390px 多仓弹窗超出视口：${JSON.stringify(mobileMetrics)}`
    );
    assert.ok(
      mobileMetrics.scrollWidth <= mobileMetrics.clientWidth + 1 &&
        mobileMetrics.documentScrollWidth <= mobileMetrics.viewportWidth + 1,
      `390px 多仓弹窗横向溢出：${JSON.stringify(mobileMetrics)}`
    );
    await page.screenshot({ path: multiRepoMobileScreenshot, fullPage: false });

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });
    const desktopMetrics = await modal.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        viewportWidth: globalThis.window.innerWidth,
        left: rect.left,
        right: rect.right,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth
      };
    });
    assert.ok(
      desktopMetrics.left >= -1 && desktopMetrics.right <= desktopMetrics.viewportWidth + 1,
      `1440px 多仓弹窗超出视口：${JSON.stringify(desktopMetrics)}`
    );
    assert.ok(
      desktopMetrics.scrollWidth <= desktopMetrics.clientWidth + 1,
      `1440px 多仓弹窗横向溢出：${JSON.stringify(desktopMetrics)}`
    );
    await page.screenshot({ path: multiRepoDesktopScreenshot, fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(async () => {
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
      await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve(undefined)));
    });

    await modal.getByTestId('multi-repo-release').click();
    const releasePanel = modal.getByTestId('multi-repo-release-panel');
    await releasePanel.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await modal.getByTestId('multi-repo-release-force').isChecked(), false);
    await modal.getByTestId('multi-repo-release-cancel').click();
    await releasePanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.multiRepoReleaseCalls.length, 0);

    await modal.getByTestId('multi-repo-release').click();
    await modal.getByTestId('multi-repo-release-confirm').click();
    const releaseBusy = modal.getByRole('button', { name: '释放中…', exact: true });
    await releaseBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await releaseBusy.isDisabled(), true);
    assert.equal(await releaseBusy.getAttribute('aria-busy'), 'true');
    const releaseSuccess = modal.getByTestId('multi-repo-release-success');
    await releaseSuccess.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await releaseSuccess.textContent()) || '', /已释放 Task Folder，分支已保留/);
    assert.equal(await modal.getByTestId('multi-repo-commit').isDisabled(), true);
    assert.equal(await modal.getByTestId('multi-repo-release').isDisabled(), true);
    await modal
      .getByTestId('multi-repo-released-hint')
      .waitFor({ state: 'visible', timeout: 5000 });
    assert.deepEqual(state.multiRepoReleaseCalls[0], {
      folderId: 'tf-e2e-1',
      confirm: true
    });

    await modal.getByTestId('multi-repo-delete-project').click();
    const deletePanel = modal.getByTestId('multi-repo-delete-panel');
    await deletePanel.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await deletePanel.textContent()) || '', /不会删除任何源目录、磁盘文件/);
    await modal.getByTestId('multi-repo-delete-cancel').click();
    await deletePanel.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.multiRepoDeleteCalls, 0);

    const projectsRefresh = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/multi-repo/projects';
    });
    await modal.getByTestId('multi-repo-delete-project').click();
    await modal.getByTestId('multi-repo-delete-confirm').click();
    const deleteBusy = modal.getByRole('button', { name: '删除中…', exact: true });
    await deleteBusy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await deleteBusy.isDisabled(), true);
    assert.equal(await deleteBusy.getAttribute('aria-busy'), 'true');
    const deletedNotice = modal.getByTestId('multi-repo-project-deleted');
    await deletedNotice.waitFor({ state: 'visible', timeout: 5000 });
    assert.match((await deletedNotice.textContent()) || '', /不会删除磁盘文件/);
    await projectsRefresh;
    await modal
      .getByTestId('multi-repo-projects-empty')
      .waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(state.multiRepoDeleteCalls, 1);
    assert.equal(state.multiRepoProjects.length, 0);

    await modal.getByTestId('multi-repo-close').click();
    await modal.waitFor({ state: 'hidden', timeout: 5000 });
  });

  await check('移除当前运行弹窗、处理中态与空列表收敛', async () => {
    const closeInspector = page
      .getByTestId('inspector-slot')
      .getByRole('button', { name: '关闭审查面板' })
      .last();
    if (await closeInspector.isVisible().catch(() => false)) {
      await closeInspector.click();
    }
    const header = page.getByTestId('workspace-header');
    await header.getByRole('button', { name: '更多操作' }).click();
    const menu = page.getByRole('menu', { name: '更多操作' });
    const removeItem = menu.getByRole('menuitem', { name: '移除当前运行…' });
    await removeItem.waitFor({ state: 'visible', timeout: 5000 });
    await removeItem.click();

    let dialog = page.getByTestId('remove-run-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await dialog.getByRole('heading', { name: '移除运行' }).isVisible(), true);
    assert.match((await dialog.textContent()) || '', /归档隐藏/);
    assert.match((await dialog.textContent()) || '', /不会删除 worktree、分支或文件/);
    assert.equal(await dialog.getByTestId('remove-run-active-warning').count(), 0);

    const dialogMetrics = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        viewportWidth: globalThis.window.innerWidth,
        left: rect.left,
        right: rect.right,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth
      };
    });
    assert.ok(
      dialogMetrics.left >= -1 && dialogMetrics.right <= dialogMetrics.viewportWidth + 1,
      `390px 移除运行弹窗超出视口：${JSON.stringify(dialogMetrics)}`
    );
    assert.ok(
      dialogMetrics.scrollWidth <= dialogMetrics.clientWidth + 1,
      `390px 移除运行弹窗内部横向溢出：${JSON.stringify(dialogMetrics)}`
    );
    await page.screenshot({ path: removeRunScreenshot, fullPage: false });

    await dialog.getByTestId('remove-run-cancel').click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal(state.deleteRunCalls, 0, '取消移除后不应发送 DELETE 请求');
    assert.equal(await page.locator('[data-run-id="run-e2e"]').count(), 1);

    await header.getByRole('button', { name: '更多操作' }).click();
    await page
      .getByRole('menu', { name: '更多操作' })
      .getByRole('menuitem', { name: '移除当前运行…' })
      .click();
    dialog = page.getByTestId('remove-run-dialog');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });

    const deleteResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === 'DELETE' && url.pathname === '/orchestration/runs/run-e2e'
      );
    });
    await dialog.getByTestId('remove-run-confirm').click();
    const busy = dialog.getByRole('button', { name: '移除中…', exact: true });
    await busy.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await busy.isDisabled(), true, '移除处理中按钮未禁用');
    assert.equal(await busy.getAttribute('aria-busy'), 'true');
    assert.equal(
      await dialog.getByTestId('remove-run-cancel').isDisabled(),
      true,
      '移除处理中取消按钮未禁用'
    );
    assert.equal((await deleteResponse).status(), 200);
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });

    await page.locator('[data-run-id="run-e2e"]').waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(state.deleteRunCalls, 1);
    assert.equal(
      await page.getByTestId('workspace-header').getByRole('heading').textContent(),
      'Agent Office'
    );
    assert.equal(await page.getByTestId('workspace-sidebar').getByText('还没有运行').count(), 1);
    const documentMetrics = await page.evaluate(() => ({
      innerWidth: globalThis.window.innerWidth,
      scrollWidth: globalThis.document.documentElement.scrollWidth
    }));
    assert.ok(documentMetrics.scrollWidth <= documentMetrics.innerWidth + 1);
  });

  await check('Run 事件流已接入 mock 路由', async () => {
    assert.ok(state.streamCalls >= 1, '未观察到 /orchestration/runs/run-e2e/stream 请求');
  });

  await check('控制台无未捕获错误', async () => {
    const expectedConflict =
      'Failed to load resource: the server responded with a status of 409 (Conflict)';
    const conflictErrors = consoleErrors.filter((text) => text === expectedConflict);
    const unexpectedErrors = consoleErrors.filter((text) => text !== expectedConflict);
    assert.deepEqual(pageErrors, [], `pageerror: ${pageErrors.join(' | ')}`);
    assert.equal(
      conflictErrors.length,
      2,
      `预期 2 条提交/PR 失败 409 控制台提示，实际 ${conflictErrors.length} 条`
    );
    assert.deepEqual(unexpectedErrors, [], `console.error: ${unexpectedErrors.join(' | ')}`);
  });

  return {
    failures,
    desktopScreenshot,
    mobileScreenshot,
    createPrScreenshot,
    mobileCreatePrScreenshot,
    prWatchScreenshot,
    mobilePrWatchScreenshot,
    removeRunScreenshot,
    multiRepoDesktopScreenshot,
    multiRepoMobileScreenshot
  };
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
    globalThis.console.log(`创建 PR 截图：${result.createPrScreenshot}`);
    globalThis.console.log(`移动创建 PR 截图：${result.mobileCreatePrScreenshot}`);
    globalThis.console.log(`PR 看护截图：${result.prWatchScreenshot}`);
    globalThis.console.log(`移动 PR 看护截图：${result.mobilePrWatchScreenshot}`);
    globalThis.console.log(`移除运行弹窗截图：${result.removeRunScreenshot}`);
    globalThis.console.log(`多仓弹窗桌面截图：${result.multiRepoDesktopScreenshot}`);
    globalThis.console.log(`多仓弹窗移动截图：${result.multiRepoMobileScreenshot}`);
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
