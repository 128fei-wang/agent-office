import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { chromium } from 'playwright-core';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const webRoot = path.resolve(scriptDir, '../..');
export const repoRoot = path.resolve(webRoot, '..');
export const bridgeScript = path.join(repoRoot, 'bridge.py');
export const serveScript = path.join(repoRoot, 'serve.py');
export const orchctlScript = path.join(repoRoot, 'scripts', 'orchctl.py');
const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const pythonBin = process.env.PYTHON || 'python3';
const DETACHED = process.platform !== 'win32';

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isExecutable(file) {
  if (!file) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findChromium() {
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
  return candidates.find(isExecutable) || null;
}

export function runBuild() {
  if (process.env.AO_SKIP_WEB_BUILD === '1') {
    const builtIndex = path.join(webRoot, 'dist', 'index.html');
    if (!fs.existsSync(builtIndex)) {
      throw new Error('AO_SKIP_WEB_BUILD=1 但 web/dist/index.html 不存在，请先运行 pnpm build');
    }
    globalThis.console.log('复用已构建的 web/dist（AO_SKIP_WEB_BUILD=1）。');
    return;
  }
  globalThis.console.log('构建 React 工作区：pnpm build');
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

export async function findFreePort() {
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

export async function isPortAvailable(port) {
  const server = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    return true;
  } catch {
    return false;
  } finally {
    try {
      await new Promise((resolve) => server.close(resolve));
    } catch {
      // 端口未监听时关闭失败可忽略。
    }
  }
}

export async function findServeOriginPort() {
  // bridge.py currently accepts browser write origins only on ports 5173/5174.
  for (const port of [5173, 5174]) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error(
    '真实 bridge E2E 需要 5173 或 5174 端口（bridge.py 允许的浏览器 Origin），但两者均被占用；请先释放其中一个端口。'
  );
}

export function runChecked(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env || process.env,
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} 失败（exit ${String(result.status)}）：${(
        result.stderr ||
        result.stdout ||
        ''
      ).trim()}`
    );
  }
  return result.stdout;
}

export function makeGitRepo(repoDir) {
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Real bridge E2E\n', 'utf8');
  runChecked('git', ['-C', repoDir, 'init', '-q']);
  runChecked('git', ['-C', repoDir, 'config', 'user.name', 'Agent Office E2E']);
  runChecked('git', ['-C', repoDir, 'config', 'user.email', 'e2e@example.test']);
  runChecked('git', ['-C', repoDir, 'add', '-A']);
  runChecked('git', ['-C', repoDir, 'commit', '-qm', 'base']);
}

export function writeExecutable(file, content) {
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

export function isolatedEnv(tempRoot, binDir) {
  const homeDir = path.join(tempRoot, 'home');
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      /^(ANTHROPIC|OPENAI|DEEPSEEK|GEMINI|GOOGLE|MOONSHOT|KIMI|DASHSCOPE|QWEN|DOUBAO|ARK|WORKBUDDY|OLLAMA)_/i.test(
        key
      )
    ) {
      continue;
    }
    if (/^(BRIDGE_|AGENT_OFFICE_|PYTHON)/i.test(key)) continue;
    env[key] = value;
  }
  env.PATH = `${binDir}${path.delimiter}${process.env.PATH || '/usr/bin:/bin'}`;
  env.HOME = homeDir;
  env.XDG_CONFIG_HOME = path.join(homeDir, '.config');
  env.XDG_CACHE_HOME = path.join(homeDir, '.cache');
  env.XDG_DATA_HOME = path.join(homeDir, '.local', 'share');
  env.NO_PROXY = '127.0.0.1,localhost,::1';
  env.no_proxy = env.NO_PROXY;
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

export function captureProcessOutput(child, label) {
  let logs = '';
  function append(chunk) {
    logs += String(chunk);
    if (logs.length > 32_000) logs = logs.slice(-32_000);
  }
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  return {
    read: () => logs,
    message: (prefix) => {
      const tail = logs.trim();
      return tail ? `${prefix}\n${label} 日志：\n${tail}` : prefix;
    }
  };
}

function processDone(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

export async function waitForHttp(url, child, capture, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (processDone(child)) {
      throw new Error(capture.message(`服务提前退出：${url}`));
    }
    try {
      const response = await globalThis.fetch(url, {
        signal: globalThis.AbortSignal.timeout(1500)
      });
      if (response.ok) return;
    } catch {
      // 服务尚未就绪，继续轮询。
    }
    await delay(120);
  }
  throw new Error(capture.message(`等待服务就绪超时：${url}`));
}

export async function startBridge({ port, env }) {
  const child = spawn(
    pythonBin,
    ['-I', bridgeScript, '--host', '127.0.0.1', '--port', String(port)],
    {
      cwd: repoRoot,
      env,
      detached: DETACHED,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const capture = captureProcessOutput(child, 'bridge.py');
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHttp(`${baseUrl}/health`, child, capture);
  return { child, baseUrl, capture };
}

export async function startServe({ port, env }) {
  const child = spawn(pythonBin, ['-I', serveScript, String(port)], {
    cwd: repoRoot,
    env,
    detached: DETACHED,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const capture = captureProcessOutput(child, 'serve.py');
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHttp(`${baseUrl}/workspace/`, child, capture);
  return { child, baseUrl, capture };
}

export async function stopProcess(child) {
  if (processDone(child)) return;
  const pid = child.pid;
  if (DETACHED && pid) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // 已退出。
      }
    }
  } else {
    child.kill('SIGTERM');
  }
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 4000);
    child.once('exit', finish);
  });
  if (processDone(child)) return;
  if (DETACHED && pid) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  } else {
    child.kill('SIGKILL');
  }
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 1500);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function stopTrackedRunners(stateDir) {
  const statePath = path.join(stateDir, 'code-workspaces.json');
  try {
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    for (const run of Array.isArray(data.runs) ? data.runs : []) {
      const pid = Number(run.pid);
      if (!Number.isInteger(pid) || pid <= 1) continue;
      const info = spawnSync('ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf8'
      });
      if (info.status !== 0 || !String(info.stdout || '').includes(stateDir)) continue;
      try {
        process.kill(DETACHED ? -pid : pid, 'SIGTERM');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // 进程已退出。
        }
      }
    }
  } catch {
    // 没有运行记录或状态尚未落盘。
  }
}

export async function bridgeRequest(baseUrl, sessionToken, pathname, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
    'X-Agent-Office-Session': sessionToken
  };
  const response = await globalThis.fetch(baseUrl + pathname, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: globalThis.AbortSignal.timeout(options.timeoutMs || 15_000)
  });
  const raw = await response.text();
  let payload = {};
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw: raw.slice(0, 1000) };
  }
  return { status: response.status, payload };
}

export function bridgeFailure(label, result) {
  const code = result.payload && typeof result.payload === 'object' ? result.payload.code : '';
  const error = result.payload && typeof result.payload === 'object' ? result.payload.error : '';
  return `${label} 失败：HTTP ${result.status}${code ? ` · ${code}` : ''}${error ? ` · ${error}` : ''}`;
}

export async function waitForBridgeJson(
  baseUrl,
  sessionToken,
  pathname,
  predicate,
  label,
  timeoutMs = 30_000
) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = null;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const result = await bridgeRequest(baseUrl, sessionToken, pathname);
      lastStatus = result.status;
      if (result.status >= 200 && result.status < 300) {
        const value = predicate(result.payload);
        if (value) return value;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(
    `等待真实 bridge 状态超时：${label}${lastStatus !== null ? `（HTTP ${lastStatus}）` : ''}${
      lastError ? `；${lastError}` : ''
    }`
  );
}

export function waitForBridgeResponse(page, bridgeBase, method, pathMatcher, timeout = 15_000) {
  return page.waitForResponse(
    (response) => {
      if (response.request().method() !== method) return false;
      let parsed;
      try {
        parsed = new URL(response.url());
      } catch {
        return false;
      }
      if (parsed.origin !== bridgeBase) return false;
      return typeof pathMatcher === 'string'
        ? parsed.pathname === pathMatcher
        : pathMatcher(parsed.pathname);
    },
    { timeout }
  );
}

export async function waitForSelectedRun(page, runId) {
  await page.waitForFunction(
    (expectedId) => {
      const doc = globalThis.document;
      const selected = doc.querySelector('.ao-run-item[data-selected="true"]');
      return selected?.getAttribute('data-run-id') === expectedId;
    },
    runId,
    { timeout: 15_000 }
  );
}

export async function waitForVisibleText(locator, label, timeout = 30_000) {
  await locator
    .first()
    .waitFor({ state: 'visible', timeout })
    .catch((error) => {
      throw new Error(`${label} 未出现：${error instanceof Error ? error.message : String(error)}`);
    });
}

export async function launchBrowser(chrome) {
  const args = [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--disable-background-networking',
    '--no-first-run'
  ];
  try {
    return await chromium.launch({
      executablePath: chrome,
      headless: true,
      args
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/MachPortRendezvousServer|bootstrap_check_in|Permission denied/i.test(message)) {
      throw error;
    }
    globalThis.console.log(
      '检测到沙箱 MachPortRendezvous 权限限制，使用 --single-process --no-zygote 重试无头浏览器。'
    );
    return chromium.launch({
      executablePath: chrome,
      headless: true,
      args: [...args, '--single-process', '--no-zygote']
    });
  }
}
