import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntimeInfo,
  AgentSessionAgentsResponse,
  DispatchAgentSessionWorkerResponse
} from '../../api/types';
import { WorkerDispatchPanel } from './WorkerDispatchPanel';

const apiMocks = vi.hoisted(() => ({
  listAgentSessionAgents: vi.fn(),
  dispatchAgentSessionWorker: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeAgent(overrides: Record<string, unknown> = {}): AgentRuntimeInfo {
  return {
    id: 'claude',
    name: 'Claude Code',
    state: 'ready',
    found: true,
    available: true,
    command: '/usr/local/bin/claude --print',
    version: '2.1.0',
    reason: '',
    ...overrides
  } as AgentRuntimeInfo;
}

const baseAgents: AgentRuntimeInfo[] = [
  makeAgent(),
  makeAgent({
    id: 'codex',
    name: 'Codex CLI',
    state: 'ready',
    found: true,
    available: true,
    command: '/opt/homebrew/bin/codex exec'
  }),
  makeAgent({
    id: 'login',
    name: '需要登录的 Agent',
    state: 'needs_login',
    found: true,
    available: false,
    command: '/usr/local/bin/login-agent',
    reason: '请先完成登录'
  }),
  makeAgent({
    id: 'missing',
    name: '未安装的 Agent',
    state: 'not_installed',
    found: false,
    available: false,
    command: '',
    reason: '未检测到可执行文件'
  })
];

function agentResponse(
  agents: AgentRuntimeInfo[] = baseAgents,
  defaultAgentKind = 'claude'
): AgentSessionAgentsResponse {
  return { ok: true, agents, defaultAgentKind };
}

function dispatchResponse(
  overrides: Partial<DispatchAgentSessionWorkerResponse> = {}
): DispatchAgentSessionWorkerResponse {
  return {
    ok: true,
    sessionId: 'sess-1',
    run: {
      id: 'run-7dc80208eb2c',
      objective: '修复登录',
      status: 'running'
    },
    task: { id: 'otask-test', title: '修复登录', status: 'dispatched' },
    dispatch: { id: 'disp-test', agentName: 'Codex CLI', status: 'running' },
    codeRun: { id: 'cr-test', branch: 'ao/worker-login' },
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderPanel(overrides: Partial<ComponentProps<typeof WorkerDispatchPanel>> = {}) {
  const props: ComponentProps<typeof WorkerDispatchPanel> = {
    open: true,
    sessionId: 'sess-1',
    workspaceName: 'Agent Office',
    defaultAgentKind: 'claude',
    onClose: vi.fn(),
    onDispatched: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<WorkerDispatchPanel {...props} />)
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.listAgentSessionAgents.mockResolvedValue(agentResponse());
  apiMocks.dispatchAgentSessionWorker.mockResolvedValue(dispatchResponse());
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('WorkerDispatchPanel', () => {
  it('open=false 时不渲染也不请求 Agent；打开后聚焦标题并展示加载态与就绪徽标', async () => {
    const closed = renderPanel({ open: false });
    expect(closed.container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMocks.listAgentSessionAgents).not.toHaveBeenCalled();
    closed.unmount();

    const pending = deferred<AgentSessionAgentsResponse>();
    apiMocks.listAgentSessionAgents.mockReturnValueOnce(pending.promise);
    renderPanel();

    expect(screen.getByRole('dialog', { name: '派 Worker' })).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('worker-dispatch-title')).toHaveFocus();
    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('worker-dispatch-agents-loading')).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(screen.getByTestId('worker-dispatch-submit')).toBeDisabled();
    expect(screen.getByTestId('worker-dispatch-workspace')).toHaveTextContent('Agent Office');
    expect(screen.getByTestId('worker-dispatch-workspace')).toHaveTextContent(
      '将在独立 worktree 中运行，不修改当前会话工作区'
    );

    await act(async () => {
      pending.resolve(agentResponse());
      await Promise.resolve();
    });

    expect(await screen.findByTestId('worker-dispatch-agent-claude')).toBeInTheDocument();
    expect(screen.getByTestId('worker-dispatch-agent-state-claude')).toHaveTextContent('已就绪');
    expect(screen.getByTestId('worker-dispatch-agent-codex')).toBeEnabled();
    expect(screen.getByTestId('worker-dispatch-agent-login')).toBeDisabled();
    expect(screen.getByTestId('worker-dispatch-agent-state-login')).toHaveTextContent('需要登录');
    expect(screen.getByTestId('worker-dispatch-agent-missing')).toBeDisabled();
    expect(screen.getByTestId('worker-dispatch-agent-state-missing')).toHaveTextContent('未安装');
    expect(screen.queryByTestId('worker-dispatch-agents-loading')).not.toBeInTheDocument();
  });

  it('Base 分支留空提示为仓库当前分支', async () => {
    renderPanel();
    await screen.findByTestId('worker-dispatch-agent-claude');

    expect(screen.getByTestId('worker-dispatch-base-branch')).toHaveAttribute(
      'placeholder',
      '留空使用仓库当前分支，如 dev'
    );
  });

  it('默认选中 defaultAgentKind 对应的可选 Agent', async () => {
    renderPanel({ defaultAgentKind: 'codex' });

    await screen.findByTestId('worker-dispatch-agent-codex');

    expect(screen.getByTestId('worker-dispatch-agent-codex')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('worker-dispatch-agent-claude')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('提交前校验标题、说明、模型与 Base 分支，不调用派发接口', async () => {
    renderPanel();
    await screen.findByTestId('worker-dispatch-agent-claude');

    fireEvent.click(screen.getByTestId('worker-dispatch-submit'));

    expect(apiMocks.dispatchAgentSessionWorker).not.toHaveBeenCalled();
    expect(screen.getByTestId('worker-dispatch-title-error')).toHaveTextContent('请填写任务标题');
    expect(screen.getByTestId('worker-dispatch-spec-error')).toHaveTextContent('请填写任务说明');
    expect(screen.getByTestId('worker-dispatch-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('worker-dispatch-error')).toHaveTextContent('请填写任务标题');

    fireEvent.change(screen.getByTestId('worker-dispatch-title'), {
      target: { value: '修复登录' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-spec'), {
      target: { value: '补充测试并验证构建' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-model'), {
      target: { value: 'bad model' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-base-branch'), {
      target: { value: 'feature/foo bar' }
    });
    fireEvent.click(screen.getByTestId('worker-dispatch-submit'));

    expect(apiMocks.dispatchAgentSessionWorker).not.toHaveBeenCalled();
    expect(screen.getByTestId('worker-dispatch-model-error')).toHaveTextContent(
      '模型名称格式不正确'
    );
    expect(screen.getByTestId('worker-dispatch-base-branch-error')).toHaveTextContent(
      'Base 分支不能包含空白字符'
    );
  });

  it('提交立即进入 busy 并防重复，成功后传正确参数、回调并重置标题说明', async () => {
    const pending = deferred<DispatchAgentSessionWorkerResponse>();
    const response = dispatchResponse();
    apiMocks.dispatchAgentSessionWorker.mockReturnValueOnce(pending.promise);
    const onDispatched = vi.fn();
    renderPanel({ onDispatched });
    await screen.findByTestId('worker-dispatch-agent-claude');

    fireEvent.change(screen.getByTestId('worker-dispatch-title'), {
      target: { value: '  修复登录  ' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-spec'), {
      target: { value: '\n 补充回归测试 \n' }
    });
    fireEvent.click(screen.getByTestId('worker-dispatch-agent-codex'));
    fireEvent.change(screen.getByTestId('worker-dispatch-permission'), {
      target: { value: 'supervised' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-model'), {
      target: { value: '  gpt-5 ' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-base-branch'), {
      target: { value: ' origin/dev ' }
    });

    const submit = screen.getByTestId('worker-dispatch-submit');
    fireEvent.click(submit);

    expect(apiMocks.dispatchAgentSessionWorker).toHaveBeenCalledTimes(1);
    expect(apiMocks.dispatchAgentSessionWorker).toHaveBeenCalledWith('sess-1', {
      title: '修复登录',
      spec: '补充回归测试',
      agentKind: 'codex',
      permissionMode: 'supervised',
      model: 'gpt-5',
      baseBranch: 'origin/dev'
    });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toHaveTextContent('派发中…');
    expect(screen.getByTestId('worker-dispatch-cancel')).toBeDisabled();

    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(apiMocks.dispatchAgentSessionWorker).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(response);
      await Promise.resolve();
    });

    expect(onDispatched).toHaveBeenCalledTimes(1);
    expect(onDispatched).toHaveBeenCalledWith(response);
    expect(screen.getByTestId('worker-dispatch-title')).toHaveValue('');
    expect(screen.getByTestId('worker-dispatch-spec')).toHaveValue('');
    expect(screen.getByTestId('worker-dispatch-agent-codex')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('worker-dispatch-permission')).toHaveValue('supervised');
    expect(screen.getByTestId('worker-dispatch-model')).toHaveValue('gpt-5');
    expect(screen.getByTestId('worker-dispatch-base-branch')).toHaveValue('origin/dev');
    expect(screen.queryByTestId('worker-dispatch-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('worker-dispatch-submit')).toBeEnabled();
  });

  it('接口 409 concurrency_limit 展示中文错误并允许重试成功', async () => {
    apiMocks.dispatchAgentSessionWorker
      .mockRejectedValueOnce(
        Object.assign(new Error('active worker limit reached'), {
          status: 409,
          code: 'concurrency_limit'
        })
      )
      .mockResolvedValueOnce(dispatchResponse());
    const onDispatched = vi.fn();
    renderPanel({ onDispatched });
    await screen.findByTestId('worker-dispatch-agent-claude');

    fireEvent.change(screen.getByTestId('worker-dispatch-title'), {
      target: { value: '修复登录' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-spec'), {
      target: { value: '补充测试' }
    });
    fireEvent.click(screen.getByTestId('worker-dispatch-submit'));

    const error = await screen.findByTestId('worker-dispatch-error');
    expect(error).toHaveTextContent('当前并发已满，请等待运行中的 Worker 完成后再派');
    expect(error).not.toHaveTextContent('active worker limit reached');
    const submit = screen.getByTestId('worker-dispatch-submit');
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute('aria-busy');
    expect(submit).toHaveTextContent('派发 Worker');
    expect(onDispatched).not.toHaveBeenCalled();

    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('worker-dispatch-error')).not.toBeInTheDocument();
    expect(apiMocks.dispatchAgentSessionWorker).toHaveBeenCalledTimes(2);

    await waitFor(() => expect(onDispatched).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('worker-dispatch-title')).toHaveValue('');
    expect(screen.getByTestId('worker-dispatch-spec')).toHaveValue('');
  });

  it('Agent 加载失败显示中文错误与重试，重试时立即 loading 并恢复列表', async () => {
    const retry = deferred<AgentSessionAgentsResponse>();
    apiMocks.listAgentSessionAgents
      .mockRejectedValueOnce({ status: 503, message: 'HTTP 503' })
      .mockReturnValueOnce(retry.promise);
    renderPanel();

    const error = await screen.findByTestId('worker-dispatch-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('加载本机 Agent 失败，请重试');
    expect(error).not.toHaveTextContent('HTTP 503');
    expect(screen.getByTestId('worker-dispatch-submit')).toBeDisabled();
    const retryButton = screen.getByTestId('worker-dispatch-agents-retry');
    expect(retryButton).toBeEnabled();

    fireEvent.click(retryButton);
    expect(screen.getByTestId('worker-dispatch-agents-loading')).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(screen.queryByTestId('worker-dispatch-error')).not.toBeInTheDocument();
    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionAgents).toHaveBeenLastCalledWith(false);

    await act(async () => {
      retry.resolve(agentResponse());
      await Promise.resolve();
    });

    expect(await screen.findByTestId('worker-dispatch-agent-claude')).toBeInTheDocument();
    expect(screen.queryByTestId('worker-dispatch-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('worker-dispatch-submit')).toBeEnabled();
  });

  it('关闭、取消与 Escape 均调用 onClose', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    await screen.findByTestId('worker-dispatch-agent-claude');

    fireEvent.click(screen.getByTestId('worker-dispatch-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('worker-dispatch-close'));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('没有可用 Agent 时禁用提交并显示中文提示', async () => {
    apiMocks.listAgentSessionAgents.mockResolvedValueOnce(
      agentResponse(
        [
          makeAgent({
            id: 'login',
            name: '需要登录',
            state: 'needs_login',
            available: false
          }),
          makeAgent({
            id: 'no-command',
            name: '缺少命令',
            state: 'ready',
            command: ''
          })
        ],
        'login'
      )
    );
    renderPanel();

    expect(await screen.findByTestId('worker-dispatch-no-agents')).toHaveTextContent(
      '当前没有可用的本机 Agent'
    );
    expect(screen.getByTestId('worker-dispatch-submit')).toBeDisabled();
    expect(screen.getByTestId('worker-dispatch-agent-login')).toBeDisabled();
    expect(screen.getByTestId('worker-dispatch-agent-no-command')).toBeDisabled();
  });

  it('切换会话或重新打开时重新加载 Agent，并清除上次标题与接口错误', async () => {
    apiMocks.dispatchAgentSessionWorker.mockRejectedValueOnce(
      Object.assign(new Error('archived'), {
        status: 409,
        code: 'session_archived'
      })
    );
    const view = renderPanel();
    await screen.findByTestId('worker-dispatch-agent-claude');
    fireEvent.change(screen.getByTestId('worker-dispatch-title'), {
      target: { value: '旧会话任务' }
    });
    fireEvent.change(screen.getByTestId('worker-dispatch-spec'), {
      target: { value: '旧会话说明' }
    });
    fireEvent.click(screen.getByTestId('worker-dispatch-submit'));
    expect(await screen.findByTestId('worker-dispatch-error')).toHaveTextContent(
      '已归档会话不能派 Worker'
    );

    view.rerender(<WorkerDispatchPanel {...view.props} open={false} sessionId="sess-2" />);
    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledTimes(1);

    const nextLoad = deferred<AgentSessionAgentsResponse>();
    apiMocks.listAgentSessionAgents.mockReturnValueOnce(nextLoad.promise);
    view.rerender(
      <WorkerDispatchPanel {...view.props} open sessionId="sess-2" defaultAgentKind={undefined} />
    );

    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionAgents).toHaveBeenLastCalledWith(false);
    expect(screen.getByTestId('worker-dispatch-title')).toHaveValue('');
    expect(screen.getByTestId('worker-dispatch-spec')).toHaveValue('');
    expect(screen.queryByTestId('worker-dispatch-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('worker-dispatch-agents-loading')).toBeInTheDocument();

    await act(async () => {
      nextLoad.resolve(agentResponse(baseAgents, 'codex'));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('worker-dispatch-agent-codex')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('390px 响应式与颜色、字号约束仅由共享 token 样式完成', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/mainsession/workerDispatch.css'),
      'utf8'
    );
    expect(css).toContain('.ao-worker-dispatch-');
    expect(css).toContain('--ao-modal-width: 640px');
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('overflow-x: hidden');
    expect(css).toMatch(/\.ao-worker-dispatch-panel\s*\{[\s\S]*min-width: 0/);
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    const fontSizes = Array.from(css.matchAll(/font-size\s*:\s*([^;]+);/g), (match) =>
      match[1].trim()
    );
    expect(fontSizes.length).toBeGreaterThan(0);
    expect(fontSizes.every((value) => value.startsWith('var(--ao-') && value.endsWith(')'))).toBe(
      true
    );
  });
});
