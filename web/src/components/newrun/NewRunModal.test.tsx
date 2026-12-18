import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentOption, ProviderInfo, RemoteHost, Workspace } from '../../api/types';
import type { CreateRunInput, NewRunModalProps } from '../contracts';
import { NewRunModal } from './NewRunModal';
import { getRunTemplate } from './runTemplates';

const workspaces: Workspace[] = [
  { id: 'ws-1', name: 'Alpha', path: '/tmp/alpha' },
  { id: 'ws-2', name: 'Beta', path: '/tmp/beta' }
];

const agents: AgentOption[] = [
  {
    id: 'codex',
    name: 'Codex',
    version: '1.2.3',
    command: 'codex exec --full-auto'
  },
  {
    id: 'claude',
    name: 'Claude',
    version: '4.5',
    command: 'claude -p',
    coordinatorCommand: 'claude --coordinator'
  }
];

const providers: ProviderInfo[] = [
  { id: 'openai', name: 'OpenAI' },
  { id: 'anthropic', name: 'Anthropic', models: ['claude-sonnet'] }
];

const remoteHosts: RemoteHost[] = [
  {
    id: 'local',
    name: 'This machine',
    environment: 'local',
    transport: 'local',
    status: 'online',
    scope: 'full',
    authorized: true,
    enabled: true,
    isLocal: true
  },
  {
    id: 'host-office',
    name: 'Office Mac',
    environment: 'office',
    transport: 'lan',
    status: 'online',
    scope: 'supervised',
    authorized: true,
    enabled: true
  },
  {
    id: 'host-readonly',
    name: 'Read Only',
    environment: 'readonly',
    transport: 'lan',
    status: 'online',
    scope: 'read',
    authorized: true,
    enabled: true
  },
  {
    id: 'host-offline',
    name: 'Offline Mac',
    environment: 'offline',
    transport: 'tailscale',
    status: 'offline',
    scope: 'supervised',
    authorized: true,
    enabled: true
  },
  {
    id: 'host-revoked',
    name: 'Revoked Mac',
    environment: 'revoked',
    transport: 'ssh',
    status: 'unauthorized',
    scope: 'supervised',
    authorized: false,
    enabled: true,
    lastError: 'remote_session_revoked'
  }
];

function setup(overrides: Partial<NewRunModalProps> = {}) {
  const onClose = vi.fn();
  const onCreate = vi.fn(async (_input: CreateRunInput) => undefined);
  const props: NewRunModalProps = {
    open: true,
    workspaces,
    agents,
    providers,
    creating: false,
    error: '',
    onClose,
    onCreate,
    ...overrides
  };
  const view = render(<NewRunModal {...props} />);
  return { ...view, props, onClose, onCreate };
}

describe('NewRunModal', () => {
  it('open=false 时不渲染弹窗', () => {
    setup({ open: false });
    expect(screen.queryByTestId('new-run-modal')).not.toBeInTheDocument();
  });

  it('展示可访问对话框并初始化 Claude / Codex、auto-edits 与并发 2', () => {
    setup();

    const dialog = screen.getByRole('dialog', { name: '新建运行' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-testid', 'new-run-modal');
    expect(screen.getByRole('button', { name: '关闭' })).toHaveAttribute(
      'title',
      '关闭新建运行弹窗'
    );
    expect(screen.getByLabelText('目标')).toHaveFocus();

    const workspace = screen.getByLabelText('项目');
    expect(workspace).toHaveValue('ws-1');
    expect(
      within(workspace).getByRole('option', { name: 'Alpha · /tmp/alpha' })
    ).toBeInTheDocument();

    const coordinator = screen.getByLabelText('协调者');
    expect(coordinator).toHaveValue('claude');
    expect(within(coordinator).getByRole('option', { name: 'Claude 4.5' })).toBeInTheDocument();

    const worker = screen.getByLabelText('Worker');
    expect(worker).toHaveValue('codex');
    expect(within(worker).getByRole('option', { name: 'Codex 1.2.3' })).toBeInTheDocument();
    expect(screen.getByLabelText('Worker 命令')).toHaveValue('codex exec --full-auto');

    expect(screen.getByLabelText('并发数')).toHaveValue('2');
    const permission = screen.getByLabelText('权限模式');
    expect(permission).toHaveValue('auto-edits');
    expect(
      within(permission)
        .getAllByRole('option')
        .map((option) => (option as HTMLOptionElement).value)
    ).toEqual(['supervised', 'auto-edits', 'auto', 'full']);
    expect(screen.getByText(/自动接受文件编辑/)).toBeInTheDocument();

    fireEvent.change(permission, { target: { value: 'full' } });
    expect(screen.getByText(/允许更广的文件与命令权限/)).toBeInTheDocument();

    fireEvent.change(worker, { target: { value: 'claude' } });
    expect(screen.getByLabelText('Worker 命令')).toHaveValue('claude -p');
  });

  it('展示三段式引导，全部主字段保持可见，高级选项仍默认折叠', () => {
    setup();

    expect(screen.getByRole('heading', { level: 3, name: '目标' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '项目与执行' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: '校验与交付' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '模板' })).toBeInTheDocument();

    [
      'new-run-objective',
      'new-run-workspace',
      'new-run-host',
      'new-run-coordinator',
      'new-run-worker',
      'new-run-worker-command',
      'new-run-concurrency',
      'new-run-permission',
      'new-run-test-command',
      'new-run-allowed-paths'
    ].forEach((testId) => {
      expect(screen.getByTestId(testId)).toBeVisible();
    });
    expect(screen.getByTestId('new-run-advanced-toggle')).toBeVisible();
    expect(screen.getByTestId('new-run-advanced-panel')).toHaveAttribute('hidden');
  });

  it('选择模板填入目标并标出选中态，同时保留用户已选仓库与高级路由', async () => {
    const { onCreate } = setup();
    const workspace = screen.getByLabelText('项目');
    fireEvent.change(workspace, { target: { value: 'ws-2' } });
    fireEvent.click(screen.getByTestId('new-run-advanced-toggle'));
    fireEvent.change(screen.getByLabelText('Worker Provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText('Worker 模型'), { target: { value: 'gpt-5.2' } });
    fireEvent.change(screen.getByLabelText('Worker Effort'), { target: { value: 'high' } });

    const bugTemplate = screen.getByTestId('new-run-template-bug');
    const researchTemplate = screen.getByTestId('new-run-template-research');
    expect(screen.getByTestId('new-run-template-feature')).toBeVisible();
    expect(screen.getByTestId('new-run-template-tests')).toBeVisible();
    expect(bugTemplate).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(bugTemplate);

    const objective = screen.getByLabelText('目标');
    expect(objective).toHaveValue(getRunTemplate('bug').objective);
    expect(objective).toHaveFocus();
    expect(bugTemplate).toHaveAttribute('aria-pressed', 'true');
    expect(workspace).toHaveValue('ws-2');
    expect(screen.getByLabelText('协调者')).toHaveValue('claude');
    expect(screen.getByLabelText('Worker')).toHaveValue('codex');
    expect(screen.getByLabelText('并发数')).toHaveValue('2');
    expect(screen.getByLabelText('权限模式')).toHaveValue('auto-edits');
    expect(screen.getByLabelText('Worker Provider')).toHaveValue('openai');
    expect(screen.getByLabelText('Worker 模型')).toHaveValue('gpt-5.2');
    expect(screen.getByLabelText('Worker Effort')).toHaveValue('high');

    fireEvent.click(researchTemplate);
    expect(objective).toHaveValue(getRunTemplate('research').objective);
    expect(bugTemplate).toHaveAttribute('aria-pressed', 'false');
    expect(researchTemplate).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(objective, {
      target: { value: '调研支付网关方案并给出推荐结论' }
    });
    expect(researchTemplate).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByTestId('new-run-submit'));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        objective: '调研支付网关方案并给出推荐结论',
        workspaceId: 'ws-2',
        providerId: 'openai',
        model: 'gpt-5.2',
        effort: 'high'
      })
    );
  });

  it('工作区延迟加载后默认选第一个，并保留用户随后手动选择的仓库', async () => {
    const { props, rerender } = setup({ workspaces: [] });
    const workspace = screen.getByLabelText('项目');
    expect(workspace).toHaveValue('');

    rerender(<NewRunModal {...props} workspaces={workspaces} />);
    await waitFor(() => expect(screen.getByLabelText('项目')).toHaveValue('ws-1'));

    fireEvent.change(screen.getByLabelText('项目'), { target: { value: 'ws-2' } });
    rerender(
      <NewRunModal
        {...props}
        workspaces={[workspaces[1], workspaces[0], { id: 'ws-3', name: 'Gamma' }]}
      />
    );
    await waitFor(() => expect(screen.getByLabelText('项目')).toHaveValue('ws-2'));
  });

  it('选择已配对远程主机时把 hostId/environment/transport 随运行创建请求发送', async () => {
    const { onCreate } = setup({ hosts: remoteHosts });

    expect(screen.getByLabelText('Worker 放置主机')).toHaveValue('local');
    fireEvent.change(screen.getByLabelText('目标'), {
      target: { value: '在远程主机执行构建' }
    });
    fireEvent.change(screen.getByLabelText('Worker 放置主机'), {
      target: { value: 'host-office' }
    });
    expect(screen.getByText(/Worker 派发目标：office · Office Mac/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('new-run-submit'));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        objective: '在远程主机执行构建',
        hostId: 'host-office',
        environment: 'office',
        transport: 'lan'
      })
    );
  });

  it('离线主机允许重新探测，已撤销和权限不足的主机被禁用并说明原因', () => {
    setup({ hosts: remoteHosts });
    const select = screen.getByLabelText('Worker 放置主机');
    const options = Array.from(select.querySelectorAll('option')).reduce<
      Record<string, HTMLOptionElement>
    >((map, option) => {
      map[option.value] = option;
      return map;
    }, {});

    expect(options['host-office']).not.toBeDisabled();
    expect(options['host-offline']).not.toBeDisabled();
    expect(options['host-offline']).toHaveTextContent('离线，提交时将重新探测');
    expect(options['host-readonly']).toBeDisabled();
    expect(options['host-readonly']).toHaveTextContent('权限不足');
    expect(options['host-revoked']).toBeDisabled();
    expect(options['host-revoked']).toHaveTextContent('配对会话已撤销或过期');
  });

  it('已选主机变为离线时显示重试提示并允许提交到后端重新探测', async () => {
    const { props, onCreate, rerender } = setup({ hosts: remoteHosts });
    fireEvent.change(screen.getByLabelText('目标'), {
      target: { value: '主机恢复后重试提交' }
    });
    fireEvent.change(screen.getByLabelText('Worker 放置主机'), {
      target: { value: 'host-office' }
    });

    rerender(
      <NewRunModal
        {...props}
        hosts={remoteHosts.map((host) =>
          host.id === 'host-office' ? { ...host, status: 'offline' } : host
        )}
      />
    );
    expect(screen.getByText(/上次检测：主机离线或不可达/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('new-run-submit'));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        objective: '主机恢复后重试提交',
        hostId: 'host-office',
        environment: 'office',
        transport: 'lan'
      })
    );
  });

  it('校验 objective、workspaceId、coordinator 与 workerCmd 必填', () => {
    const { onCreate } = setup({ workspaces: [], agents: [] });

    const workspace = screen.getByLabelText('项目');
    expect(workspace).toHaveValue('');
    expect(screen.getByText('还没有可用的项目工作区')).toBeInTheDocument();
    expect(screen.getByText(/主机\/工作区\/多仓/)).toBeInTheDocument();
    expect(screen.getByText(/前往添加工作区/)).toBeInTheDocument();
    expect(workspace).toHaveAttribute('aria-describedby', expect.stringContaining('-hint'));
    expect(screen.getByTestId('new-run-submit')).toHaveAttribute(
      'title',
      '请先添加项目工作区，再创建运行。'
    );

    fireEvent.click(screen.getByRole('button', { name: '创建运行' }));

    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.getByText('请填写运行目标')).toBeInTheDocument();
    expect(screen.getByText('请选择项目工作区')).toBeInTheDocument();
    expect(screen.getByText('请选择协调者 Agent')).toBeInTheDocument();
    expect(screen.getByText('请填写 Worker 命令')).toBeInTheDocument();
    expect(screen.getByLabelText('目标')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('new-run-workspace')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Worker 命令')).toHaveAttribute('aria-invalid', 'true');
  });

  it('填写必填项后提交完整 payload，并在创建中阻止重复提交', async () => {
    let resolveCreate: (() => void) | undefined;
    const onCreate = vi.fn(
      (_input: CreateRunInput) =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        })
    );
    setup({ onCreate });

    fireEvent.change(screen.getByLabelText('目标'), { target: { value: '  修复移动端溢出  ' } });
    fireEvent.change(screen.getByLabelText('项目'), { target: { value: 'ws-2' } });
    fireEvent.change(screen.getByLabelText('Worker 命令'), {
      target: { value: '  codex exec --safe "$PROMPT"  ' }
    });
    fireEvent.change(screen.getByLabelText('并发数'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('权限模式'), { target: { value: 'full' } });
    fireEvent.change(screen.getByLabelText('测试命令（可选）'), {
      target: { value: '  pnpm test  ' }
    });
    fireEvent.change(screen.getByLabelText('允许路径（可选）'), {
      target: { value: 'src/**, tests/**，docs/*.md, ,' }
    });

    const submit = screen.getByTestId('new-run-submit');
    fireEvent.click(submit);
    fireEvent.submit(screen.getByTestId('new-run-form'));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate).toHaveBeenCalledWith({
      objective: '修复移动端溢出',
      workspaceId: 'ws-2',
      coordinatorAgent: 'Claude',
      coordinatorCmd: 'claude --coordinator',
      workerCmd: 'codex exec --safe "$PROMPT"',
      agentCmd: 'codex exec --safe "$PROMPT"',
      agentName: 'Codex',
      concurrency: 3,
      permissionMode: 'full',
      testCommand: 'pnpm test',
      allowedPaths: ['src/**', 'tests/**', 'docs/*.md']
    });
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('创建中…');
    expect(submit).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      resolveCreate?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(submit).toHaveTextContent('创建运行'));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('高级路由区折叠可选，并仅透传非空的 provider / model / effort', async () => {
    const { onCreate } = setup();
    const toggle = screen.getByTestId('new-run-advanced-toggle');
    const panel = screen.getByTestId('new-run-advanced-panel');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveAttribute('hidden');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveAttribute('hidden');

    const coordinatorProvider = screen.getByLabelText('协调者 Provider');
    expect(
      within(coordinatorProvider).getByRole('option', { name: 'Anthropic · anthropic' })
    ).toBeInTheDocument();
    fireEvent.change(coordinatorProvider, { target: { value: 'anthropic' } });
    fireEvent.change(screen.getByLabelText('协调者模型'), {
      target: { value: '  claude-opus-4-1  ' }
    });
    fireEvent.change(screen.getByLabelText('协调者 Effort'), { target: { value: 'max' } });
    fireEvent.change(screen.getByLabelText('Worker Provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText('Worker 模型'), { target: { value: 'gpt-5.2' } });
    fireEvent.change(screen.getByLabelText('Worker Effort'), { target: { value: 'low' } });
    fireEvent.change(screen.getByLabelText('目标'), { target: { value: '验证路由透传' } });

    fireEvent.click(screen.getByRole('button', { name: '创建运行' }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        objective: '验证路由透传',
        coordinatorProviderId: 'anthropic',
        coordinatorModel: 'claude-opus-4-1',
        coordinatorEffort: 'max',
        providerId: 'openai',
        model: 'gpt-5.2',
        effort: 'low'
      })
    );
  });

  it('支持遮罩、关闭按钮、取消按钮和 Escape 关闭，点击内部不关闭', () => {
    const { onClose } = setup();

    fireEvent.click(screen.getByRole('heading', { name: '新建运行' }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('new-run-modal-overlay'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(3);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(4);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(5);
  });

  it('creating 时禁用关闭与提交，并忽略遮罩和 Escape', () => {
    const { onClose, onCreate } = setup({ creating: true });

    const submit = screen.getByTestId('new-run-submit');
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('创建中…');
    expect(screen.getByRole('button', { name: '关闭' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();
    expect(screen.getByLabelText('目标')).toBeDisabled();

    fireEvent.click(screen.getByTestId('new-run-modal-overlay'));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.submit(screen.getByTestId('new-run-form'));
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('创建失败时保持弹窗与草稿，并展示 props.error', async () => {
    let rejectCreate: ((reason?: unknown) => void) | undefined;
    const onCreate = vi.fn(
      (_input: CreateRunInput) =>
        new Promise<void>((_resolve, reject) => {
          rejectCreate = reject;
        })
    );
    const { props, rerender } = setup({ onCreate });
    const objective = screen.getByLabelText('目标');
    fireEvent.change(objective, { target: { value: '失败后保留这段目标' } });

    fireEvent.click(screen.getByTestId('new-run-submit'));
    expect(screen.getByTestId('new-run-submit')).toHaveTextContent('创建中…');

    await act(async () => {
      rejectCreate?.(new Error('invalid provider'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId('new-run-submit')).toHaveTextContent('创建运行');
    });

    rerender(<NewRunModal {...props} error="创建失败：Provider 不受支持" />);
    expect(screen.getByRole('alert')).toHaveTextContent('创建失败：Provider 不受支持');
    expect(screen.getByTestId('new-run-modal')).toBeInTheDocument();
    expect(objective).toHaveValue('失败后保留这段目标');
  });

  it('再次打开时重置表单，元数据延迟加载后补齐默认值', async () => {
    const { props, rerender } = setup({ workspaces: [], agents: [] });
    expect(screen.getByText('还没有代码工作区')).toBeInTheDocument();
    expect(screen.getByLabelText('Worker 命令')).toHaveValue('');

    rerender(<NewRunModal {...props} workspaces={workspaces} agents={agents} />);
    await waitFor(() => expect(screen.getByLabelText('项目')).toHaveValue('ws-1'));
    await waitFor(() => expect(screen.getByLabelText('协调者')).toHaveValue('claude'));
    await waitFor(() => expect(screen.getByLabelText('Worker')).toHaveValue('codex'));
    await waitFor(() => {
      expect(screen.getByLabelText('Worker 命令')).toHaveValue('codex exec --full-auto');
    });

    fireEvent.change(screen.getByLabelText('目标'), { target: { value: '会被重置' } });
    fireEvent.change(screen.getByLabelText('权限模式'), { target: { value: 'full' } });
    rerender(<NewRunModal {...props} workspaces={workspaces} agents={agents} open={false} />);
    expect(screen.queryByTestId('new-run-modal')).not.toBeInTheDocument();

    rerender(<NewRunModal {...props} workspaces={workspaces} agents={agents} open />);
    await waitFor(() => expect(screen.getByLabelText('目标')).toHaveValue(''));
    expect(screen.getByLabelText('权限模式')).toHaveValue('auto-edits');
    expect(screen.getByLabelText('Worker 命令')).toHaveValue('codex exec --full-auto');
  });

  it('按 Worker 能力禁用不支持的权限模式，并在切换时自动回退且说明原因', () => {
    const capabilityAgents: AgentOption[] = [
      {
        ...agents[0],
        id: 'claude',
        name: 'Claude',
        capabilities: {
          permissionModes: ['supervised', 'auto-edits', 'auto', 'full']
        }
      },
      {
        id: 'gemini',
        name: 'Gemini CLI',
        command: 'gemini --prompt "$AGENT_OFFICE_PROMPT"',
        capabilities: { permissionModes: ['auto-edits'] }
      }
    ];
    setup({ agents: capabilityAgents });

    const permission = screen.getByLabelText('权限模式');
    fireEvent.change(permission, { target: { value: 'full' } });
    expect(permission).toHaveValue('full');

    fireEvent.change(screen.getByLabelText('Worker'), { target: { value: 'gemini' } });

    expect(permission).toHaveValue('auto-edits');
    const options = Array.from(permission.querySelectorAll('option')).reduce<
      Record<string, HTMLOptionElement>
    >((map, option) => {
      map[option.value] = option;
      return map;
    }, {});
    expect(options.supervised).toBeDisabled();
    expect(options['auto-edits']).not.toBeDisabled();
    expect(options.auto).toBeDisabled();
    expect(options.full).toBeDisabled();
    expect(options.supervised).toHaveTextContent('该 Agent 不支持');
    expect(options.supervised).toHaveAttribute('aria-disabled', 'true');
    expect(options.full).toHaveAttribute('title', expect.stringContaining('Gemini CLI'));

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/不支持“完全访问 · full”/);
    expect(status).toHaveTextContent(/已自动切换为“自动接受编辑 · auto-edits”/);
    expect(status).toHaveTextContent(/权限选项按 Worker Gemini CLI 的能力限制/);
  });

  it('Worker 仅支持部分模式时按 supervised 优先选择安全回退', () => {
    const capabilityAgents: AgentOption[] = [
      {
        ...agents[0],
        id: 'claude',
        name: 'Claude',
        capabilities: { permissionModes: ['supervised', 'auto-edits', 'auto', 'full'] }
      },
      {
        id: 'strict',
        name: 'Strict Worker',
        command: 'strict --run "$AGENT_OFFICE_PROMPT"',
        capabilities: { permissionModes: ['supervised', 'full'] }
      }
    ];
    setup({ agents: capabilityAgents });

    const permission = screen.getByLabelText('权限模式');
    fireEvent.change(permission, { target: { value: 'auto' } });
    fireEvent.change(screen.getByLabelText('Worker'), { target: { value: 'strict' } });

    expect(permission).toHaveValue('supervised');
    expect(screen.getByRole('status')).toHaveTextContent(/已自动切换为“受监督 · supervised”/);
  });

  it('缺失 capabilities.permissionModes 时不限制权限选项', () => {
    const unknownAgents: AgentOption[] = [
      {
        id: 'claude',
        name: 'Claude',
        command: 'claude -p',
        capabilities: { model: { supported: true } }
      },
      {
        id: 'codex',
        name: 'Codex',
        command: 'codex exec --sandbox workspace-write',
        capabilities: {}
      }
    ];
    setup({ agents: unknownAgents });

    const permission = screen.getByLabelText('权限模式');
    const options = within(permission).getAllByRole('option');
    expect(options).toHaveLength(4);
    options.forEach((option) => expect(option).not.toBeDisabled());
    expect(permission).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('permissionModes 为空数组时禁用新建并说明无法创建', () => {
    const emptyAgents: AgentOption[] = [
      { ...agents[0], id: 'claude', name: 'Claude' },
      {
        id: 'empty',
        name: 'Empty Worker',
        command: 'empty-agent "$AGENT_OFFICE_PROMPT"',
        capabilities: { permissionModes: [] }
      }
    ];
    const { onCreate } = setup({ agents: emptyAgents });

    fireEvent.change(screen.getByLabelText('Worker'), { target: { value: 'empty' } });

    const permission = screen.getByLabelText('权限模式');
    const submit = screen.getByTestId('new-run-submit');
    expect(permission).toBeDisabled();
    expect(permission).toHaveValue('');
    expect(permission).toHaveAttribute('aria-invalid', 'true');
    expect(submit).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      /Empty Worker 未声明任何可用权限模式，无法创建运行/
    );
    within(permission)
      .getAllByRole('option')
      .filter((option) => (option as HTMLOptionElement).value)
      .forEach((option) => expect(option).toBeDisabled());

    fireEvent.submit(screen.getByTestId('new-run-form'));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('协调者能力差异显示限制提示，但只按 Worker 能力限制并允许提交', async () => {
    const capabilityAgents: AgentOption[] = [
      {
        ...agents[0],
        id: 'claude',
        name: 'Claude',
        capabilities: { permissionModes: ['supervised', 'auto-edits', 'auto', 'full'] }
      },
      {
        ...agents[0],
        id: 'codex',
        name: 'Codex',
        capabilities: { permissionModes: ['supervised', 'auto-edits', 'auto', 'full'] }
      },
      {
        id: 'gemini',
        name: 'Gemini CLI',
        command: 'gemini --prompt "$AGENT_OFFICE_PROMPT"',
        coordinatorCommand: 'gemini --coordinator "$AGENT_OFFICE_PROMPT"',
        capabilities: { permissionModes: ['auto-edits'] }
      }
    ];
    const { onCreate } = setup({ agents: capabilityAgents });

    const permission = screen.getByLabelText('权限模式');
    fireEvent.change(permission, { target: { value: 'full' } });
    fireEvent.change(screen.getByLabelText('协调者'), { target: { value: 'gemini' } });

    expect(permission).toHaveValue('auto-edits');
    expect(screen.getByRole('status')).toHaveTextContent(/服务端创建时只校验 Worker 权限/);

    fireEvent.change(permission, { target: { value: 'full' } });
    expect(permission).toHaveValue('full');
    expect(within(permission).getByRole('option', { name: '完全访问 · full' })).not.toBeDisabled();
    expect(
      screen
        .getAllByRole('status')
        .map((node) => node.textContent)
        .join(' ')
    ).toMatch(/当前权限模式“完全访问 · full”不在协调者 Gemini CLI 声明的支持范围内/);

    fireEvent.change(screen.getByLabelText('目标'), { target: { value: '验证协调者提示' } });
    fireEvent.click(screen.getByTestId('new-run-submit'));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        coordinatorAgent: 'Gemini CLI',
        permissionMode: 'full'
      })
    );
  });

  it('服务端 409 权限拒绝时映射中文、保留表单、高亮权限区且不重复提交', async () => {
    let rejectCreate: ((reason?: unknown) => void) | undefined;
    const onCreate = vi.fn(
      (_input: CreateRunInput) =>
        new Promise<void>((_resolve, reject) => {
          rejectCreate = reject;
        })
    );
    setup({ onCreate });

    const objective = screen.getByLabelText('目标');
    const workerCmd = screen.getByLabelText('Worker 命令');
    const permission = screen.getByLabelText('权限模式');
    fireEvent.change(objective, { target: { value: '保留这段目标' } });
    fireEvent.change(workerCmd, { target: { value: 'gemini --prompt "$AGENT_OFFICE_PROMPT"' } });
    fireEvent.change(permission, { target: { value: 'full' } });

    fireEvent.click(screen.getByTestId('new-run-submit'));
    fireEvent.click(screen.getByTestId('new-run-submit'));
    fireEvent.submit(screen.getByTestId('new-run-form'));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('new-run-submit')).toBeDisabled();

    await act(async () => {
      rejectCreate?.({
        name: 'ApiError',
        message: "permission_mode_unsupported (409)：gemini does not support permissionMode 'full'",
        code: 'permission_mode_unsupported',
        status: 409,
        payload: {
          code: 'permission_mode_unsupported',
          error: "gemini does not support permissionMode 'full'"
        }
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/当前 Worker Agent 不支持所选权限模式/);
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/permission_mode_unsupported · HTTP 409/);
    expect(screen.getByRole('alert')).toHaveTextContent(
      /gemini does not support permissionMode 'full'/
    );
    expect(screen.getByTestId('new-run-modal')).toBeInTheDocument();
    expect(screen.getByTestId('new-run-submit')).toBeEnabled();
    expect(objective).toHaveValue('保留这段目标');
    expect(workerCmd).toHaveValue('gemini --prompt "$AGENT_OFFICE_PROMPT"');
    expect(permission).toHaveValue('full');
    expect(permission).toHaveAttribute('aria-invalid', 'true');
    expect(permission).toHaveAttribute('aria-describedby', expect.stringContaining('server-error'));
    expect(permission).toHaveFocus();
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('服务端 400 路由/模型拒绝显示中文错误并保留高级表单内容', async () => {
    const serverError = {
      name: 'ApiError',
      message: "model_effort_unsupported (400)：effort 'max' is not supported by provider 'openai'",
      code: 'model_effort_unsupported',
      status: 400,
      payload: {
        code: 'model_effort_unsupported',
        error: "effort 'max' is not supported by provider 'openai'"
      }
    };
    const onCreate = vi.fn(async (_input: CreateRunInput) => {
      throw serverError;
    });
    setup({ onCreate });

    fireEvent.click(screen.getByTestId('new-run-advanced-toggle'));
    const objective = screen.getByLabelText('目标');
    const workerModel = screen.getByLabelText('Worker 模型');
    const workerEffort = screen.getByLabelText('Worker Effort');
    fireEvent.change(objective, { target: { value: '保留高级路由内容' } });
    fireEvent.change(screen.getByLabelText('Worker Provider'), { target: { value: 'openai' } });
    fireEvent.change(workerModel, { target: { value: 'gpt-5.2' } });
    fireEvent.change(workerEffort, { target: { value: 'max' } });

    fireEvent.click(screen.getByTestId('new-run-submit'));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /当前 Provider、模型或 Effort 组合不受支持/
      )
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/model_effort_unsupported · HTTP 400/);
    expect(screen.getByTestId('new-run-modal')).toBeInTheDocument();
    expect(objective).toHaveValue('保留高级路由内容');
    expect(workerModel).toHaveValue('gpt-5.2');
    expect(workerEffort).toHaveValue('max');
    expect(screen.getByTestId('new-run-advanced-panel')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('new-run-permission')).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('服务端 remote_session_revoked 映射中文并聚焦主机选择', async () => {
    const onCreate = vi.fn(async (_input: CreateRunInput) => {
      throw {
        name: 'ApiError',
        message: 'remote_session_revoked (403)：remote session was revoked',
        code: 'remote_session_revoked',
        status: 403,
        payload: {
          code: 'remote_session_revoked',
          error: 'remote session was revoked'
        }
      };
    });
    setup({ onCreate, hosts: remoteHosts });

    const objective = screen.getByLabelText('目标');
    const host = screen.getByLabelText('Worker 放置主机');
    fireEvent.change(objective, { target: { value: '远程会话撤销后提交' } });
    fireEvent.change(host, { target: { value: 'host-office' } });
    fireEvent.click(screen.getByTestId('new-run-submit'));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/所选主机的配对会话已撤销，请重新配对/)
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/remote_session_revoked · HTTP 403/);
    expect(host).toHaveAttribute('aria-invalid', 'true');
    expect(host).toHaveFocus();
    expect(objective).toHaveValue('远程会话撤销后提交');
    expect(host).toHaveValue('host-office');
  });
});
