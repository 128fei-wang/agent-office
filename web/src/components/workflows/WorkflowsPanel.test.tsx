import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowAsk, WorkflowDefinition, WorkflowRun } from '../../api/types';
import { WorkflowsPanel } from './WorkflowsPanel';

const apiMocks = vi.hoisted(() => ({
  listWorkflows: vi.fn(),
  listWorkflowRuns: vi.fn(),
  listWorkflowAsks: vi.fn(),
  createWorkflow: vi.fn(),
  startWorkflow: vi.fn(),
  cancelWorkflowRun: vi.fn(),
  resolveWorkflowAsk: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function apiError(code: string, message: string, status = 400): Error {
  return Object.assign(new Error(`${code} (${status})：${message}`), {
    code,
    status,
    payload: { code, error: message }
  });
}

const definition: WorkflowDefinition = {
  id: 'wf-111111111111',
  name: '发布检查',
  description: '运行人工确认与验证步骤',
  workspace: '/tmp/workflow-space',
  maxConcurrency: 1,
  timeoutSeconds: 3600,
  everySeconds: null,
  webhookConfigured: true,
  steps: [
    {
      id: 'confirm',
      type: 'ask',
      question: '是否继续发布？',
      options: ['继续', '停止'],
      requiredReason: true
    }
  ],
  createdAt: '2026-12-17T08:00:00Z',
  updatedAt: '2026-12-17T08:00:00Z'
};

const run: WorkflowRun = {
  id: 'wr-111111111111',
  workflowId: definition.id,
  workflowName: definition.name,
  status: 'running',
  trigger: { type: 'manual', at: '2026-12-17T08:01:00Z' },
  currentStepId: 'confirm',
  createdAt: '2026-12-17T08:01:00Z',
  updatedAt: '2026-12-17T08:01:05Z',
  stepStates: [
    {
      stepId: 'confirm',
      type: 'ask',
      status: 'waiting_ask',
      attempts: 0
    }
  ]
};

const ask: WorkflowAsk = {
  id: 'wa-111111111111',
  runId: run.id,
  workflowId: definition.id,
  workflowName: definition.name,
  stepId: 'confirm',
  question: '是否继续发布？',
  options: ['继续', '停止'],
  requiredReason: true,
  status: 'pending',
  createdAt: '2026-12-17T08:01:05Z'
};

function renderPanel(onClose = vi.fn()) {
  return {
    ...render(<WorkflowsPanel open onClose={onClose} />),
    onClose
  };
}

beforeEach(() => {
  apiMocks.listWorkflows.mockResolvedValue({ workflows: [definition] });
  apiMocks.listWorkflowRuns.mockResolvedValue({ runs: [run] });
  apiMocks.listWorkflowAsks.mockResolvedValue({ asks: [ask] });
  apiMocks.createWorkflow.mockResolvedValue({ workflow: definition });
  apiMocks.startWorkflow.mockResolvedValue({ run });
  apiMocks.cancelWorkflowRun.mockResolvedValue({
    run: { ...run, status: 'cancelled' }
  });
  apiMocks.resolveWorkflowAsk.mockResolvedValue({
    ask: { ...ask, status: 'resolved' },
    run
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('WorkflowsPanel', () => {
  it('renders nothing when closed and does not load data', () => {
    const view = render(<WorkflowsPanel open={false} onClose={vi.fn()} />);
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMocks.listWorkflows).not.toHaveBeenCalled();
  });

  it('shows an immediate loading state, then definitions, runs, and asks', async () => {
    const definitions = deferred<{ workflows: WorkflowDefinition[] }>();
    apiMocks.listWorkflows.mockReturnValueOnce(definitions.promise);
    renderPanel();

    const dialog = screen.getByRole('dialog', { name: '工作流' });
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('workflows-loading')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('workflows-loading')).toHaveTextContent('正在加载工作流');
    expect(screen.getByTestId('workflows-refresh')).toBeDisabled();
    expect(screen.getByTestId('workflows-refresh')).toHaveTextContent('刷新中');

    await act(async () => {
      definitions.resolve({ workflows: [definition] });
    });

    await waitFor(() => expect(screen.queryByTestId('workflows-loading')).not.toBeInTheDocument());
    expect(screen.getByTestId(`workflow-definition-${definition.id}`)).toHaveTextContent(
      '发布检查'
    );
    expect(screen.getByTestId(`workflow-run-${run.id}`)).toHaveTextContent('运行中');
    expect(screen.getByTestId(`workflow-ask-${ask.id}`)).toHaveTextContent('是否继续发布？');
    expect(screen.getByTestId('workflows-refresh')).toBeEnabled();
  });

  it('shows a load error, retries with busy feedback, and recovers', async () => {
    apiMocks.listWorkflows.mockRejectedValueOnce(
      apiError('unauthorized', 'browser session required', 401)
    );
    renderPanel();
    const alert = await screen.findByTestId('workflows-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('浏览器会话无效或已过期');
    expect(screen.queryByTestId('workflows-loading')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    const refresh = screen.getByTestId('workflows-refresh');
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByTestId(`workflow-definition-${definition.id}`)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('workflows-error')).not.toBeInTheDocument());
    expect(apiMocks.listWorkflows).toHaveBeenCalledTimes(2);
  });

  it('prevents duplicate starts, shows success, and retries failures with the same key', async () => {
    renderPanel();
    const start = await screen.findByRole('button', { name: '启动工作流 发布检查' });
    const first = deferred<{ run: WorkflowRun }>();
    apiMocks.startWorkflow.mockReturnValueOnce(first.promise);

    fireEvent.click(start);
    expect(start).toBeDisabled();
    expect(start).toHaveTextContent('启动中…');
    expect(start).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(start);
    expect(apiMocks.startWorkflow).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.resolve({ run: { ...run, status: 'succeeded' } });
    });
    expect(await screen.findByTestId('workflows-notice')).toHaveTextContent('已启动「发布检查」');
    expect(screen.getByTestId(`workflow-run-${run.id}`)).toHaveAttribute(
      'data-status',
      'succeeded'
    );

    apiMocks.startWorkflow.mockRejectedValueOnce(
      apiError('workflow_failed', 'workflow operation failed', 500)
    );
    fireEvent.click(start);
    expect(start).toBeDisabled();
    const error = await screen.findByTestId(`workflow-start-error-${definition.id}`);
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('工作流操作失败');
    expect(start).toBeEnabled();
    expect(start).toHaveTextContent('重试启动');

    const retry = deferred<{ run: WorkflowRun }>();
    apiMocks.startWorkflow.mockReturnValueOnce(retry.promise);
    fireEvent.click(start);
    expect(start).toBeDisabled();
    expect(start).toHaveTextContent('启动中…');
    await act(async () => {
      retry.resolve({ run: { ...run, id: 'wr-222222222222', status: 'queued' } });
    });
    expect(await screen.findByText('wr-222222222222')).toBeInTheDocument();
    const calls = apiMocks.startWorkflow.mock.calls;
    expect(calls[1][1].idempotencyKey).toBe(calls[2][1].idempotencyKey);
  });

  it('cancels a run with busy/disable feedback, exposes failure, and retries', async () => {
    renderPanel();
    const cancel = await screen.findByRole('button', { name: `取消运行 ${run.id}` });
    apiMocks.cancelWorkflowRun.mockRejectedValueOnce(
      apiError('workflow_failed', 'workflow operation failed', 500)
    );
    fireEvent.click(cancel);
    expect(cancel).toBeDisabled();
    expect(cancel).toHaveTextContent('取消中…');
    expect(cancel).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(cancel);
    expect(apiMocks.cancelWorkflowRun).toHaveBeenCalledTimes(1);

    const error = await screen.findByTestId(`workflow-cancel-error-${run.id}`);
    expect(error).toHaveAttribute('role', 'alert');
    expect(cancel).toBeEnabled();
    expect(cancel).toHaveTextContent('重试取消');

    const retry = deferred<{ run: WorkflowRun }>();
    apiMocks.cancelWorkflowRun.mockReturnValueOnce(retry.promise);
    fireEvent.click(cancel);
    expect(cancel).toBeDisabled();
    expect(cancel).toHaveTextContent('取消中…');
    await act(async () => {
      retry.resolve({ run: { ...run, status: 'cancelled' } });
    });
    await waitFor(() =>
      expect(screen.getByTestId(`workflow-run-${run.id}`)).toHaveAttribute(
        'data-status',
        'cancelled'
      )
    );
    expect(screen.queryByRole('button', { name: `取消运行 ${run.id}` })).not.toBeInTheDocument();
    expect(screen.getByTestId('workflows-notice')).toHaveTextContent('已取消运行');
  });

  it('validates ask answers and required reason, then submits with immediate busy state', async () => {
    renderPanel();
    const panel = await screen.findByTestId(`workflow-ask-${ask.id}`);
    const submit = within(panel).getByTestId(`workflow-ask-submit-${ask.id}`);
    fireEvent.click(submit);
    expect(within(panel).getByRole('alert')).toHaveTextContent('请选择选项或填写回答');
    expect(apiMocks.resolveWorkflowAsk).not.toHaveBeenCalled();

    fireEvent.change(within(panel).getByTestId(`workflow-ask-option-${ask.id}`), {
      target: { value: '继续' }
    });
    fireEvent.click(submit);
    expect(within(panel).getByRole('alert')).toHaveTextContent('请填写理由');
    expect(apiMocks.resolveWorkflowAsk).not.toHaveBeenCalled();

    fireEvent.change(within(panel).getByTestId(`workflow-ask-reason-${ask.id}`), {
      target: { value: '已检查发布清单' }
    });
    const pending = deferred<{ ask: WorkflowAsk; run: WorkflowRun }>();
    apiMocks.resolveWorkflowAsk.mockReturnValueOnce(pending.promise);
    apiMocks.listWorkflowAsks.mockResolvedValue({ asks: [] });
    apiMocks.listWorkflowRuns.mockResolvedValue({ runs: [run] });
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('提交中…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(submit);
    expect(apiMocks.resolveWorkflowAsk).toHaveBeenCalledTimes(1);
    expect(apiMocks.resolveWorkflowAsk).toHaveBeenCalledWith(run.id, 'confirm', {
      answer: '继续',
      reason: '已检查发布清单'
    });

    await act(async () => {
      pending.resolve({
        ask: { ...ask, status: 'resolved' },
        run: { ...run, status: 'running' }
      });
    });
    await waitFor(() =>
      expect(screen.queryByTestId(`workflow-ask-${ask.id}`)).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('workflows-notice')).toHaveTextContent('已回答');
  });

  it('keeps ask values on failure and exposes a retry state', async () => {
    renderPanel();
    const panel = await screen.findByTestId(`workflow-ask-${ask.id}`);
    fireEvent.change(within(panel).getByTestId(`workflow-ask-custom-${ask.id}`), {
      target: { value: '可以继续' }
    });
    fireEvent.change(within(panel).getByTestId(`workflow-ask-reason-${ask.id}`), {
      target: { value: '人工确认' }
    });
    apiMocks.resolveWorkflowAsk.mockRejectedValueOnce(
      apiError('ask_not_pending', 'ask is no longer pending', 409)
    );
    const submit = within(panel).getByTestId(`workflow-ask-submit-${ask.id}`);
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('提交中…');
    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent('问题已经处理');
    expect(submit).toBeEnabled();
    expect(submit).toHaveTextContent('重试提交');
    expect(within(panel).getByTestId(`workflow-ask-custom-${ask.id}`)).toHaveValue('可以继续');

    apiMocks.resolveWorkflowAsk.mockResolvedValueOnce({
      ask: { ...ask, status: 'resolved' },
      run
    });
    apiMocks.listWorkflowAsks.mockResolvedValue({ asks: [] });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(screen.queryByTestId(`workflow-ask-${ask.id}`)).not.toBeInTheDocument()
    );
  });

  it('validates and creates a definition with immediate busy and failure retry states', async () => {
    apiMocks.listWorkflows.mockResolvedValue({ workflows: [] });
    apiMocks.listWorkflowRuns.mockResolvedValue({ runs: [] });
    apiMocks.listWorkflowAsks.mockResolvedValue({ asks: [] });
    renderPanel();
    expect(await screen.findByTestId('workflows-empty')).toHaveTextContent('暂无工作流定义');

    fireEvent.click(screen.getByTestId('workflow-create-toggle'));
    const createForm = screen.getByTestId('workflow-create-form');
    const nameInput = within(createForm).getByTestId('workflow-create-name');
    const stepsInput = within(createForm).getByTestId('workflow-create-steps');
    const submit = within(createForm).getByTestId('workflow-create-submit');
    fireEvent.change(nameInput, { target: { value: '夜间检查' } });
    fireEvent.change(stepsInput, { target: { value: '[{"type":"code","command":"echo bad"}]' } });
    fireEvent.click(submit);
    expect(within(createForm).getByTestId('workflow-create-error')).toHaveTextContent('argv');
    expect(apiMocks.createWorkflow).not.toHaveBeenCalled();

    fireEvent.change(stepsInput, {
      target: { value: JSON.stringify([{ id: 'ask-1', type: 'ask', question: '继续？' }]) }
    });
    apiMocks.createWorkflow.mockRejectedValueOnce(apiError('bad_steps', 'steps are invalid', 400));
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('创建中…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    const failure = await within(createForm).findByTestId('workflow-create-error');
    expect(failure).toHaveTextContent('请至少添加一个有效步骤');
    expect(submit).toBeEnabled();
    expect(submit).toHaveTextContent('重试创建');
    expect(nameInput).toHaveValue('夜间检查');

    const pending = deferred<{ workflow: WorkflowDefinition }>();
    apiMocks.createWorkflow.mockReturnValueOnce(pending.promise);
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('创建中…');
    fireEvent.click(submit);
    expect(apiMocks.createWorkflow).toHaveBeenCalledTimes(2);
    const created = { ...definition, id: 'wf-222222222222', name: '夜间检查' };
    await act(async () => {
      pending.resolve({ workflow: created });
    });
    expect(await screen.findByTestId(`workflow-definition-${created.id}`)).toHaveTextContent(
      '夜间检查'
    );
    expect(screen.queryByTestId('workflow-create-form')).not.toBeInTheDocument();
    expect(screen.getByTestId('workflows-notice')).toHaveTextContent('已创建工作流');
  });

  it('closes through the close button', async () => {
    const onClose = vi.fn();
    renderPanel(onClose);
    await screen.findByTestId(`workflow-definition-${definition.id}`);
    fireEvent.click(screen.getByTestId('workflows-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
