import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentOption, ProviderInfo, Workspace } from '../../api/types';
import type { CreateRunInput, NewRunModalProps } from '../contracts';
import { NewRunModal } from './NewRunModal';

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

  it('校验 objective、workspaceId、coordinator 与 workerCmd 必填', () => {
    const { onCreate } = setup({ workspaces: [], agents: [] });

    fireEvent.click(screen.getByRole('button', { name: '创建运行' }));

    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.getByText('请填写运行目标')).toBeInTheDocument();
    expect(screen.getByText('请选择项目工作区')).toBeInTheDocument();
    expect(screen.getByText('请选择协调者 Agent')).toBeInTheDocument();
    expect(screen.getByText('请填写 Worker 命令')).toBeInTheDocument();
    expect(screen.getByLabelText('目标')).toHaveAttribute('aria-invalid', 'true');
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

    fireEvent.click(screen.getByTestId('new-run-modal'));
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

    fireEvent.click(screen.getByTestId('new-run-modal'));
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
});
