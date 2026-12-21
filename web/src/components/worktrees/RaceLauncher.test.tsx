import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RaceLauncher } from './RaceLauncher';
import type { RaceAgentOption, RaceResult, RaceRequest } from './raceUtils';

const workspaces = [
  { id: 'ws-1', name: 'Agent Office' },
  { id: 'ws-2', name: 'Second Repo' }
];

const baseAgents: RaceAgentOption[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    ready: true,
    state: 'ready',
    supportsModel: true,
    supportsEffort: true,
    supportedEfforts: ['low', 'medium', 'high'],
    permissionModes: ['supervised', 'auto-edits']
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    ready: true,
    state: 'ready',
    supportsModel: false,
    supportsEffort: true,
    supportedEfforts: ['low', 'high']
  },
  {
    id: 'login',
    name: '需要登录的 Agent',
    ready: false,
    state: 'needs_login',
    reason: '请先完成登录'
  },
  {
    id: 'missing',
    name: '未安装的 Agent',
    ready: false,
    state: 'not_installed',
    reason: '未检测到可执行文件'
  }
];

const successResult: RaceResult = {
  run: { id: 'run-9f8e7d6c', objective: '修复登录', status: 'running' },
  count: 2,
  items: [
    {
      agentKind: 'claude',
      agentName: 'Claude Code',
      status: 'running',
      taskId: 'otask-1',
      dispatchId: 'disp-1',
      codeRunId: 'cr-1',
      error: ''
    },
    {
      agentKind: 'codex',
      agentName: 'Codex CLI',
      status: 'running',
      taskId: 'otask-2',
      dispatchId: 'disp-2',
      codeRunId: 'cr-2',
      error: ''
    }
  ]
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderLauncher(overrides: Partial<ComponentProps<typeof RaceLauncher>> = {}) {
  const props: ComponentProps<typeof RaceLauncher> = {
    open: true,
    onClose: vi.fn(),
    workspaces,
    defaultWorkspaceId: 'ws-1',
    loadAgents: vi.fn().mockResolvedValue(baseAgents),
    launchRace: vi.fn().mockResolvedValue(successResult),
    onLaunched: vi.fn(),
    ...overrides
  };
  return { props, ...render(<RaceLauncher {...props} />) };
}

async function waitForAgents() {
  return screen.findByTestId('race-agent-claude');
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('RaceLauncher', () => {
  it('open=false 时不渲染也不加载 Agent', () => {
    const loadAgents = vi.fn().mockResolvedValue(baseAgents);
    const { container } = renderLauncher({ open: false, loadAgents });
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('race-launcher')).not.toBeInTheDocument();
    expect(loadAgents).not.toHaveBeenCalled();
  });

  it('打开后展示标题、说明、默认工作区与加载态，加载完成显示 Agent 就绪状态', async () => {
    const pending = deferred<RaceAgentOption[]>();
    const loadAgents = vi.fn().mockReturnValue(pending.promise);
    renderLauncher({ loadAgents, defaultWorkspaceId: 'ws-2' });

    const dialog = screen.getByRole('dialog', { name: '同题竞速' });
    expect(dialog).toBe(screen.getByTestId('race-launcher'));
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('race-overlay')).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      '同一题目在各自 worktree 并行走 2–4 个 Agent，对比 diff 后择优验收'
    );
    expect(loadAgents).toHaveBeenCalledTimes(1);
    expect(loadAgents).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('race-workspace')).toHaveValue('ws-2');
    expect(screen.getByTestId('race-prompt')).toHaveFocus();
    expect(screen.getByTestId('race-prompt-count')).toHaveTextContent('0/8000');
    expect(screen.getByTestId('race-agents-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('race-submit')).toBeEnabled();

    await act(async () => {
      pending.resolve(baseAgents);
      await Promise.resolve();
    });

    expect(await screen.findByTestId('race-agent-claude')).toBeInTheDocument();
    expect(screen.queryByTestId('race-agents-loading')).not.toBeInTheDocument();
    const claude = screen.getByTestId('race-agent-claude');
    const codex = screen.getByTestId('race-agent-codex');
    const login = screen.getByTestId('race-agent-login');
    const missing = screen.getByTestId('race-agent-missing');
    expect(claude).toBeEnabled();
    expect(claude).not.toBeChecked();
    expect(codex).toBeEnabled();
    expect(codex).not.toBeChecked();
    expect(login).toBeDisabled();
    expect(missing).toBeDisabled();
    expect(screen.getByText('Claude Code')).toBeInTheDocument();
    expect(screen.getAllByText('已就绪')).toHaveLength(2);
    expect(screen.getByTestId('race-agent-state-claude')).toHaveTextContent('已就绪');
    expect(screen.getByTestId('race-agent-state-login')).toHaveTextContent('未就绪');
    expect(screen.getByText('未就绪：请先完成登录')).toBeInTheDocument();
    expect(screen.getByText('未就绪：未检测到可执行文件')).toBeInTheDocument();
    expect(screen.getByTestId('race-advanced-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('race-model-claude')).not.toBeInTheDocument();
  });

  it('未指定 defaultWorkspaceId 时默认选择首个工作区', async () => {
    renderLauncher({ defaultWorkspaceId: undefined });
    await waitForAgents();
    expect(screen.getByTestId('race-workspace')).toHaveValue('ws-1');
  });

  it('加载 Agent 失败显示中文错误，重试调用 loadAgents(true) 并恢复列表', async () => {
    const loadAgents = vi
      .fn()
      .mockRejectedValueOnce(new Error('加载 Agent 失败'))
      .mockResolvedValueOnce(baseAgents);
    renderLauncher({ loadAgents });

    const alert = await screen.findByTestId('race-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('加载 Agent 失败');
    expect(screen.getByTestId('race-agents-error')).toHaveTextContent('加载 Agent 失败');
    expect(screen.queryByTestId('race-agents-loading')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('race-agents-retry'));
    expect(loadAgents).toHaveBeenCalledTimes(2);
    expect(loadAgents).toHaveBeenLastCalledWith(true);

    expect(await screen.findByTestId('race-agent-claude')).toBeInTheDocument();
    expect(screen.queryByTestId('race-agents-error')).not.toBeInTheDocument();
    expect(loadAgents).toHaveBeenCalledTimes(2);
  });

  it('加载 Agent 失败且无错误详情时显示兜底中文错误', async () => {
    const loadAgents = vi.fn().mockRejectedValueOnce({});
    renderLauncher({ loadAgents });
    expect(await screen.findByTestId('race-agents-error')).toHaveTextContent(
      '启动竞速失败，请重试'
    );
    expect(screen.getByTestId('race-agents-retry')).toBeInTheDocument();
  });

  it('提交前校验空题目、未选工作区、仅 1 个 Agent，且不调用 launchRace', async () => {
    const launchRace = vi.fn().mockResolvedValue(successResult);
    renderLauncher({ launchRace });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-submit'));

    let error = screen.getByTestId('race-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('请填写竞速题目');
    expect(launchRace).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '修复登录' } });
    fireEvent.click(screen.getByTestId('race-submit'));
    error = screen.getByTestId('race-error');
    expect(error).toHaveTextContent('请至少选择 2 个 Agent');
    expect(launchRace).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('race-workspace'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('race-agent-codex'));
    fireEvent.click(screen.getByTestId('race-submit'));
    expect(screen.getByTestId('race-error')).toHaveTextContent('请选择工作区');
    expect(launchRace).not.toHaveBeenCalled();
  });

  it('题目超过 8000 个字符时阻止提交并提示', async () => {
    const launchRace = vi.fn().mockResolvedValue(successResult);
    renderLauncher({ launchRace });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-prompt'), {
      target: { value: 'x'.repeat(8001) }
    });
    expect(screen.getByTestId('race-prompt-count')).toHaveTextContent('8001/8000');
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-agent-codex'));
    fireEvent.click(screen.getByTestId('race-submit'));

    expect(screen.getByTestId('race-error')).toHaveTextContent('题目不能超过 8000 个字符');
    expect(launchRace).not.toHaveBeenCalled();
  });

  it('选择 5 个 Agent 提交时提示最多选择 4 个', async () => {
    const fiveAgents: RaceAgentOption[] = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
      id,
      name: `Agent ${id}`,
      ready: true
    }));
    const launchRace = vi.fn().mockResolvedValue(successResult);
    renderLauncher({
      loadAgents: vi.fn().mockResolvedValue(fiveAgents),
      launchRace
    });
    await screen.findByTestId('race-agent-a');

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '修复登录' } });
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      fireEvent.click(screen.getByTestId(`race-agent-${id}`));
    }
    fireEvent.click(screen.getByTestId('race-submit'));

    expect(screen.getByTestId('race-error')).toHaveTextContent('最多选择 4 个 Agent');
    expect(launchRace).not.toHaveBeenCalled();
  });

  it('重复的 Agent 组合提交时提示不能重复', async () => {
    const duplicateAgents: RaceAgentOption[] = [
      { id: 'claude', name: 'Claude A', ready: true },
      { id: 'claude', name: 'Claude B', ready: true }
    ];
    const launchRace = vi.fn().mockResolvedValue(successResult);
    renderLauncher({
      loadAgents: vi.fn().mockResolvedValue(duplicateAgents),
      launchRace
    });
    const checkboxes = await screen.findAllByTestId('race-agent-claude');
    expect(checkboxes).toHaveLength(2);
    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '修复登录' } });
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);
    fireEvent.click(screen.getByTestId('race-submit'));

    expect(screen.getByTestId('race-error')).toHaveTextContent('同一 Agent 组合不能重复');
    expect(launchRace).not.toHaveBeenCalled();
  });

  it('高级选项默认折叠，展开后按能力显示模型/effort/权限，并提交正确请求体', async () => {
    const pending = deferred<RaceResult>();
    const launchRace = vi.fn().mockReturnValue(pending.promise);
    const onLaunched = vi.fn();
    renderLauncher({ launchRace, onLaunched });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-workspace'), { target: { value: 'ws-2' } });
    fireEvent.change(screen.getByTestId('race-prompt'), {
      target: { value: '  修复登录并补充测试  ' }
    });
    expect(screen.getByTestId('race-prompt-count')).toHaveTextContent('13/8000');
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-agent-codex'));

    const toggle = screen.getByTestId('race-advanced-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('race-model-claude')).not.toBeInTheDocument();
    expect(screen.queryByTestId('race-permission-claude')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('race-model-claude')).toBeInTheDocument();
    expect(screen.queryByTestId('race-model-codex')).not.toBeInTheDocument();
    expect(screen.getByTestId('race-effort-claude')).toBeInTheDocument();
    expect(screen.getByTestId('race-effort-codex')).toBeInTheDocument();
    expect(screen.getByTestId('race-permission-claude')).toHaveValue('auto-edits');
    expect(screen.getByTestId('race-permission-codex')).toHaveValue('auto-edits');

    const permissionOptions = Array.from(
      (screen.getByTestId('race-permission-claude') as HTMLSelectElement).options
    ).map((option) => [option.value, option.textContent]);
    expect(permissionOptions).toEqual([
      ['supervised', '监督模式'],
      ['auto-edits', '自动编辑']
    ]);
    const effortOptions = Array.from(
      (screen.getByTestId('race-effort-claude') as HTMLSelectElement).options
    ).map((option) => option.value);
    expect(effortOptions).toEqual(['', 'low', 'medium', 'high']);

    fireEvent.change(screen.getByTestId('race-model-claude'), {
      target: { value: '  claude-opus  ' }
    });
    fireEvent.change(screen.getByTestId('race-effort-claude'), { target: { value: 'high' } });
    fireEvent.change(screen.getByTestId('race-permission-claude'), {
      target: { value: 'supervised' }
    });
    fireEvent.change(screen.getByTestId('race-effort-codex'), { target: { value: 'low' } });

    const submit = screen.getByTestId('race-submit');
    fireEvent.click(submit);

    const expectedBody: RaceRequest = {
      workspaceId: 'ws-2',
      prompt: '修复登录并补充测试',
      agents: [
        {
          agentKind: 'claude',
          model: 'claude-opus',
          effort: 'high',
          permissionMode: 'supervised'
        },
        { agentKind: 'codex', effort: 'low', permissionMode: 'auto-edits' }
      ]
    };
    expect(launchRace).toHaveBeenCalledTimes(1);
    expect(launchRace).toHaveBeenCalledWith(expectedBody);
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toHaveTextContent('正在启动…');

    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(launchRace).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(successResult);
      await Promise.resolve();
    });

    expect(await screen.findByTestId('race-result')).toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(submit).toHaveTextContent('启动竞速');
    expect(onLaunched).toHaveBeenCalledTimes(1);
    expect(onLaunched).toHaveBeenCalledWith(successResult);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('race-model-claude')).not.toBeInTheDocument();
  });

  it('缺省高级选项时省略空 model/effort，permissionMode 默认 auto-edits', async () => {
    const launchRace = vi.fn().mockResolvedValue(successResult);
    renderLauncher({ launchRace });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '修复登录' } });
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-agent-codex'));
    fireEvent.click(screen.getByTestId('race-advanced-toggle'));
    fireEvent.change(screen.getByTestId('race-model-claude'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('race-submit'));

    expect(launchRace).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      prompt: '修复登录',
      agents: [
        { agentKind: 'claude', permissionMode: 'auto-edits' },
        { agentKind: 'codex', permissionMode: 'auto-edits' }
      ]
    });
    await screen.findByTestId('race-result');
  });

  it('成功展示摘要、run.id 与每个 Agent 结果，并调用 onLaunched', async () => {
    const mixedResult: RaceResult = {
      run: { id: 'run-9f8e7d6c', objective: '修复登录', status: 'running' },
      count: 1,
      items: [
        {
          agentKind: 'claude',
          agentName: 'Claude Code',
          status: 'running',
          taskId: 'otask-1',
          dispatchId: 'disp-1',
          codeRunId: 'cr-1'
        },
        {
          agentKind: 'codex',
          agentName: 'Codex CLI',
          status: 'failed',
          taskId: 'otask-2',
          dispatchId: 'disp-2',
          codeRunId: '',
          error: '工作区初始化失败'
        }
      ]
    };
    const launchRace = vi.fn().mockResolvedValue(mixedResult);
    const onLaunched = vi.fn();
    renderLauncher({ launchRace, onLaunched });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '修复登录' } });
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-agent-codex'));
    fireEvent.click(screen.getByTestId('race-submit'));

    const result = await screen.findByTestId('race-result');
    expect(result).toHaveTextContent('已启动 1 个竞速 Worker，1 个启动失败（run-9f8e7d6c）');
    expect(result).toHaveTextContent('run-9f8e7d6c');
    expect(result).toHaveTextContent('Claude Code');
    expect(result).toHaveTextContent('已启动');
    expect(result).toHaveTextContent('cr-1');
    expect(result).toHaveTextContent('otask-1');
    expect(result).toHaveTextContent('Codex CLI');
    expect(result).toHaveTextContent('工作区初始化失败');
    expect(result).toHaveTextContent('otask-2');
    expect(screen.queryByTestId('race-error')).not.toBeInTheDocument();
    expect(onLaunched).toHaveBeenCalledTimes(1);
    expect(onLaunched).toHaveBeenCalledWith(mixedResult);
  });

  it('启动失败显示中文错误并保留输入，重试成功后清除错误', async () => {
    const launchRace = vi
      .fn()
      .mockRejectedValueOnce({ error: '竞速服务暂不可用' })
      .mockResolvedValueOnce(successResult);
    const onLaunched = vi.fn();
    renderLauncher({ launchRace, onLaunched });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '修复登录' } });
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-agent-codex'));
    fireEvent.click(screen.getByTestId('race-submit'));

    const error = await screen.findByTestId('race-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('竞速服务暂不可用');
    expect(screen.queryByTestId('race-result')).not.toBeInTheDocument();
    expect(onLaunched).not.toHaveBeenCalled();
    expect(screen.getByTestId('race-prompt')).toHaveValue('修复登录');
    expect(screen.getByTestId('race-agent-claude')).toBeChecked();
    expect(screen.getByTestId('race-agent-codex')).toBeChecked();
    expect(screen.getByTestId('race-submit')).toBeEnabled();

    fireEvent.click(screen.getByTestId('race-submit'));
    expect(launchRace).toHaveBeenCalledTimes(2);
    expect(launchRace).toHaveBeenLastCalledWith({
      workspaceId: 'ws-1',
      prompt: '修复登录',
      agents: [
        { agentKind: 'claude', permissionMode: 'auto-edits' },
        { agentKind: 'codex', permissionMode: 'auto-edits' }
      ]
    });

    expect(await screen.findByTestId('race-result')).toHaveTextContent(
      '已启动 2 个竞速 Worker（run-9f8e7d6c）'
    );
    expect(screen.queryByTestId('race-error')).not.toBeInTheDocument();
    expect(onLaunched).toHaveBeenCalledTimes(1);
    expect(onLaunched).toHaveBeenCalledWith(successResult);
  });

  it('关闭后重新打开保留上次输入，但清除错误与结果并重新加载 Agent', async () => {
    const launchRace = vi.fn().mockRejectedValueOnce(new Error('首次启动失败'));
    const loadAgents = vi.fn().mockResolvedValue(baseAgents);
    const { props, rerender } = renderLauncher({ loadAgents, launchRace });
    await waitForAgents();

    fireEvent.change(screen.getByTestId('race-prompt'), { target: { value: '保留的题目' } });
    fireEvent.click(screen.getByTestId('race-agent-claude'));
    fireEvent.click(screen.getByTestId('race-agent-codex'));
    fireEvent.click(screen.getByTestId('race-advanced-toggle'));
    fireEvent.change(screen.getByTestId('race-model-claude'), {
      target: { value: 'claude-opus' }
    });
    fireEvent.change(screen.getByTestId('race-permission-claude'), {
      target: { value: 'supervised' }
    });
    fireEvent.click(screen.getByTestId('race-submit'));
    expect(await screen.findByTestId('race-error')).toHaveTextContent('首次启动失败');

    rerender(<RaceLauncher {...props} open={false} />);
    expect(screen.queryByTestId('race-launcher')).not.toBeInTheDocument();

    rerender(<RaceLauncher {...props} open />);
    expect(loadAgents).toHaveBeenCalledTimes(2);
    expect(loadAgents).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId('race-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('race-result')).not.toBeInTheDocument();

    await waitForAgents();
    expect(screen.getByTestId('race-prompt')).toHaveValue('保留的题目');
    expect(screen.getByTestId('race-agent-claude')).toBeChecked();
    expect(screen.getByTestId('race-agent-codex')).toBeChecked();
    expect(screen.queryByTestId('race-model-claude')).not.toBeInTheDocument();
    expect(screen.getByTestId('race-advanced-toggle')).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByTestId('race-advanced-toggle'));
    expect(screen.getByTestId('race-model-claude')).toHaveValue('claude-opus');
    expect(screen.getByTestId('race-permission-claude')).toHaveValue('supervised');
  });

  it('关闭按钮与 Escape 均调用 onClose', async () => {
    const onClose = vi.fn();
    renderLauncher({ onClose });
    await waitForAgents();

    fireEvent.click(screen.getByTestId('race-close'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
