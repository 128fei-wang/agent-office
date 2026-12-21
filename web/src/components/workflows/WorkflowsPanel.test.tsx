import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowAsk, WorkflowDefinition, WorkflowRun } from '../../api/types';
import { WorkflowsPanel } from './WorkflowsPanel';

const apiMocks = vi.hoisted(() => ({
  listWorkflows: vi.fn(),
  listWorkflowRuns: vi.fn(),
  listWorkflowAsks: vi.fn(),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(),
  getWorkflowWebhookToken: vi.fn(),
  rotateWorkflowWebhookToken: vi.fn(),
  startWorkflow: vi.fn(),
  cancelWorkflowRun: vi.fn(),
  retryWorkflowRun: vi.fn(),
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
  apiMocks.updateWorkflow.mockResolvedValue({ workflow: definition });
  apiMocks.deleteWorkflow.mockResolvedValue({ ok: true, removed: true });
  apiMocks.getWorkflowWebhookToken.mockResolvedValue({
    webhook: { configured: true, token: 'a'.repeat(64) }
  });
  apiMocks.rotateWorkflowWebhookToken.mockResolvedValue({
    webhook: { configured: true, token: 'b'.repeat(64) }
  });
  apiMocks.startWorkflow.mockResolvedValue({ run });
  apiMocks.cancelWorkflowRun.mockResolvedValue({
    run: { ...run, status: 'cancelled' }
  });
  apiMocks.retryWorkflowRun.mockResolvedValue({
    run: { ...run, id: 'wr-retry-1', status: 'queued' }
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

  it('shows failed step errors and retries failed runs with an idempotency key', async () => {
    const failedRun: WorkflowRun = {
      ...run,
      id: 'wr-222222222222',
      status: 'failed',
      error: 'code_failed: exit status 3',
      currentStepId: 'run',
      stepStates: [
        { stepId: 'confirm', type: 'ask', status: 'succeeded', attempts: 1, output: '批准' },
        { stepId: 'run', type: 'code', status: 'failed', attempts: 1, error: 'boom-fail' }
      ]
    };
    const succeededRun: WorkflowRun = {
      ...run,
      id: 'wr-444444444444',
      status: 'succeeded',
      currentStepId: '',
      stepStates: [{ stepId: 'confirm', type: 'ask', status: 'succeeded', attempts: 1 }]
    };
    const retriedRun: WorkflowRun = {
      ...run,
      id: 'wr-333333333333',
      status: 'queued',
      trigger: { type: 'retry', at: '2026-12-17T08:05:00Z' },
      retryOf: failedRun.id,
      retriedFromStatus: 'failed',
      stepStates: []
    };
    apiMocks.listWorkflowRuns.mockResolvedValue({ runs: [failedRun, succeededRun] });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('workflow-run-wr-222222222222')).toBeTruthy());
    const card = screen.getByTestId('workflow-run-wr-222222222222');
    expect(card).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('workflow-run-step-error-wr-222222222222-run').textContent).toContain(
      'boom-fail'
    );
    expect(screen.queryByTestId('retry-workflow-run-wr-444444444444')).toBeNull();

    const retry = deferred<{ run: WorkflowRun; existing?: boolean }>();
    apiMocks.retryWorkflowRun.mockReturnValueOnce(retry.promise);
    const button = screen.getByTestId('retry-workflow-run-wr-222222222222');
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('重试中…');
    fireEvent.click(button);
    expect(apiMocks.retryWorkflowRun).toHaveBeenCalledTimes(1);
    const [runId, body] = apiMocks.retryWorkflowRun.mock.calls[0];
    expect(runId).toBe('wr-222222222222');
    expect(typeof body.idempotencyKey).toBe('string');
    expect(body.idempotencyKey.length).toBeGreaterThan(0);

    await act(async () => {
      retry.resolve({ run: retriedRun });
    });
    await waitFor(() => expect(screen.getByTestId('workflow-run-wr-333333333333')).toBeTruthy());
    const retriedCard = screen.getByTestId('workflow-run-wr-333333333333');
    expect(retriedCard.textContent).toContain('重试运行');
    expect(retriedCard.textContent).toContain('wr-222222222222');
    expect(screen.getByTestId('workflows-notice')).toHaveTextContent('已创建重试运行');
  });

  it('shows a Chinese retry error and keeps the failed run retryable', async () => {
    const failedRun: WorkflowRun = {
      ...run,
      id: 'wr-555555555555',
      status: 'timed_out',
      currentStepId: 'confirm',
      stepStates: []
    };
    apiMocks.listWorkflowRuns.mockResolvedValue({ runs: [failedRun] });
    apiMocks.retryWorkflowRun.mockRejectedValueOnce(
      apiError('run_not_terminal', 'workflow run is still active', 409)
    );
    renderPanel();
    const button = await screen.findByTestId('retry-workflow-run-wr-555555555555');
    await act(async () => {
      fireEvent.click(button);
    });
    const error = await screen.findByTestId('workflow-retry-error-wr-555555555555');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error.textContent).toContain('运行仍在进行中');
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('重试创建');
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
    expect(await screen.findByTestId('workflows-empty')).toHaveTextContent('还没有工作流');

    fireEvent.click(screen.getByTestId('workflow-create-toggle'));
    const createForm = screen.getByTestId('workflow-create-form');
    expect(within(createForm).getByText('执行步骤（JSON）')).toBeInTheDocument();
    expect(within(createForm).getByText('PR 自动响应规则（JSON，可选）')).toBeInTheDocument();
    const nameInput = within(createForm).getByTestId('workflow-create-name');
    const stepsInput = within(createForm).getByTestId('workflow-create-steps');
    const submit = within(createForm).getByTestId('workflow-create-submit');
    fireEvent.change(nameInput, { target: { value: '夜间检查' } });
    fireEvent.change(stepsInput, { target: { value: '[{"type":"code","command":"echo bad"}]' } });
    fireEvent.click(submit);
    expect(within(createForm).getByTestId('workflow-create-error')).toHaveTextContent(
      '命令参数列表（argv）'
    );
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

  it('creates parallel and PR-trigger definitions from the JSON templates', async () => {
    apiMocks.listWorkflows.mockResolvedValue({ workflows: [] });
    apiMocks.listWorkflowRuns.mockResolvedValue({ runs: [] });
    apiMocks.listWorkflowAsks.mockResolvedValue({ asks: [] });
    renderPanel();
    await screen.findByTestId('workflows-empty');
    fireEvent.click(screen.getByTestId('workflow-create-toggle'));
    fireEvent.change(screen.getByTestId('workflow-create-name'), {
      target: { value: '并行 PR 检查' }
    });
    fireEvent.click(screen.getByTestId('workflow-insert-parallel'));
    fireEvent.click(screen.getByTestId('workflow-pr-template'));
    const pending = deferred<{ workflow: WorkflowDefinition }>();
    apiMocks.createWorkflow.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByTestId('workflow-create-submit'));
    expect(screen.getByTestId('workflow-create-submit')).toHaveTextContent('创建中…');
    const body = apiMocks.createWorkflow.mock.calls[0][0];
    expect(body.steps[0]).toMatchObject({
      type: 'parallel',
      maxConcurrency: 2,
      failureMode: 'collect'
    });
    expect(body.steps[0].steps).toHaveLength(2);
    expect(body.prTrigger).toMatchObject({
      enabled: true,
      events: ['pull_request', 'check_run']
    });
    await act(async () => {
      pending.resolve({
        workflow: {
          ...definition,
          id: 'wf-333333333333',
          name: '并行 PR 检查',
          prTrigger: body.prTrigger
        }
      });
    });
    expect(await screen.findByText('并行 PR 检查')).toBeInTheDocument();
  });

  it('edits a definition with immediate save feedback and retry-safe payload', async () => {
    renderPanel();
    await screen.findByTestId(`workflow-definition-${definition.id}`);
    fireEvent.click(screen.getByTestId(`edit-workflow-${definition.id}`));
    const form = screen.getByTestId('workflow-create-form');
    expect(within(form).getByText('编辑工作流')).toBeInTheDocument();
    expect(within(form).getByTestId('workflow-create-name')).toHaveValue('发布检查');
    expect(
      (within(form).getByTestId('workflow-create-steps') as HTMLTextAreaElement).value
    ).toContain('"confirm"');
    fireEvent.change(within(form).getByTestId('workflow-create-name'), {
      target: { value: '发布检查 v2' }
    });
    fireEvent.change(within(form).getByTestId('workflow-create-pr-trigger'), {
      target: {
        value: JSON.stringify({
          enabled: true,
          events: ['pull_request'],
          branches: ['main']
        })
      }
    });
    const pending = deferred<{ workflow: WorkflowDefinition }>();
    apiMocks.updateWorkflow.mockReturnValueOnce(pending.promise);
    const submit = within(form).getByTestId('workflow-create-submit');
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('保存中…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(submit);
    expect(apiMocks.updateWorkflow).toHaveBeenCalledTimes(1);
    expect(apiMocks.updateWorkflow.mock.calls[0][0]).toBe(definition.id);
    expect(apiMocks.updateWorkflow.mock.calls[0][1]).toMatchObject({
      name: '发布检查 v2',
      everySeconds: null,
      prTrigger: {
        enabled: true,
        events: ['pull_request'],
        branches: ['main']
      }
    });
    await act(async () => {
      pending.resolve({
        workflow: {
          ...definition,
          name: '发布检查 v2',
          prTrigger: {
            enabled: true,
            events: ['pull_request'],
            branches: ['main']
          }
        }
      });
    });
    expect(await screen.findByTestId('workflows-notice')).toHaveTextContent('已更新工作流');
    expect(screen.getByTestId(`workflow-definition-${definition.id}`)).toHaveTextContent(
      '发布检查 v2'
    );
    expect(screen.queryByTestId('workflow-create-form')).not.toBeInTheDocument();
  });

  it('views and rotates the webhook token with confirm, busy, failure, and retry states', async () => {
    renderPanel();
    await screen.findByTestId(`workflow-definition-${definition.id}`);
    const tokenPending = deferred<{
      webhook: { configured: boolean; token: string };
    }>();
    apiMocks.getWorkflowWebhookToken.mockReturnValueOnce(tokenPending.promise);
    const viewButton = screen.getByTestId(`workflow-token-toggle-${definition.id}`);
    fireEvent.click(viewButton);
    expect(viewButton).toBeDisabled();
    expect(viewButton).toHaveTextContent('读取中…');
    expect(viewButton).toHaveAttribute('aria-busy', 'true');
    await act(async () => {
      tokenPending.resolve({
        webhook: { configured: true, token: 'a'.repeat(64) }
      });
    });
    const tokenBox = await screen.findByTestId(`workflow-token-value-${definition.id}`);
    expect(tokenBox).toHaveTextContent('a'.repeat(64));

    fireEvent.click(screen.getByTestId(`workflow-token-rotate-${definition.id}`));
    expect(screen.getByTestId(`workflow-token-confirm-${definition.id}`)).toHaveTextContent(
      '旧令牌立即失效'
    );
    const firstRotate = deferred<{
      webhook: { configured: boolean; token: string };
    }>();
    apiMocks.rotateWorkflowWebhookToken.mockReturnValueOnce(firstRotate.promise);
    const confirmRotate = screen.getByTestId(`workflow-token-confirm-button-${definition.id}`);
    fireEvent.click(confirmRotate);
    expect(confirmRotate).toBeDisabled();
    expect(confirmRotate).toHaveTextContent('轮换中…');
    expect(confirmRotate).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(confirmRotate);
    expect(apiMocks.rotateWorkflowWebhookToken).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstRotate.reject(apiError('workflow_failed', 'rotation failed', 500));
    });
    expect(await screen.findByTestId(`workflow-token-error-${definition.id}`)).toHaveTextContent(
      '工作流操作失败'
    );
    expect(confirmRotate).toBeEnabled();
    expect(confirmRotate).toHaveTextContent('重试轮换');

    const secondRotate = deferred<{
      webhook: { configured: boolean; token: string };
    }>();
    apiMocks.rotateWorkflowWebhookToken.mockReturnValueOnce(secondRotate.promise);
    fireEvent.click(confirmRotate);
    await act(async () => {
      secondRotate.resolve({
        webhook: { configured: true, token: 'b'.repeat(64) }
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId(`workflow-token-value-${definition.id}`)).toHaveTextContent(
        'b'.repeat(64)
      )
    );
    expect(screen.getByTestId('workflows-notice')).toHaveTextContent('旧令牌已失效');
    expect(screen.queryByTestId(`workflow-token-confirm-${definition.id}`)).not.toBeInTheDocument();
  });

  it('confirms deletion, prevents duplicate requests, exposes failure, and removes on success', async () => {
    renderPanel();
    await screen.findByTestId(`workflow-definition-${definition.id}`);
    fireEvent.click(screen.getByTestId(`delete-workflow-${definition.id}`));
    expect(screen.getByTestId(`workflow-delete-confirm-${definition.id}`)).toHaveTextContent(
      '历史运行会保留'
    );
    const first = deferred<{ ok: boolean; removed: boolean }>();
    apiMocks.deleteWorkflow.mockReturnValueOnce(first.promise);
    const confirm = screen.getByTestId(`workflow-delete-confirm-button-${definition.id}`);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('删除中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(confirm);
    expect(apiMocks.deleteWorkflow).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.reject(apiError('workflow_active', 'active runs', 409));
    });
    expect(await screen.findByTestId(`workflow-delete-error-${definition.id}`)).toHaveTextContent(
      '进行中的运行'
    );
    expect(confirm).toBeEnabled();
    expect(confirm).toHaveTextContent('重试删除');

    const second = deferred<{ ok: boolean; removed: boolean }>();
    apiMocks.deleteWorkflow.mockReturnValueOnce(second.promise);
    fireEvent.click(confirm);
    await act(async () => {
      second.resolve({ ok: true, removed: true });
    });
    await waitFor(() =>
      expect(screen.queryByTestId(`workflow-definition-${definition.id}`)).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('workflows-notice')).toHaveTextContent('已删除工作流');
  });

  it('closes through the close button', async () => {
    const onClose = vi.fn();
    renderPanel(onClose);
    await screen.findByTestId(`workflow-definition-${definition.id}`);
    fireEvent.click(screen.getByTestId('workflows-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
