import { describe, expect, it } from 'vitest';
import type { WorkflowRun } from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';
import {
  appendWorkflowStepTemplate,
  answerFromWorkflowForm,
  BRANCH_WORKFLOW_STEPS_TEMPLATE,
  canRetryWorkflowRun,
  formatWorkflowSchedule,
  isActiveWorkflowRun,
  isTerminalWorkflowStatus,
  mergeWorkflowRun,
  PARALLEL_WORKFLOW_STEPS_TEMPLATE,
  parseWorkflowPrTrigger,
  parseWorkflowCreateForm,
  parseWorkflowStepsJson,
  summarizePrTrigger,
  summarizeWorkflowSteps,
  workflowDefinitionToForm,
  workflowErrorText,
  workflowStatusLabel,
  workflowStatusTone,
  workflowTriggerLabel
} from './workflowUtils';

describe('workflowUtils', () => {
  it('maps statuses, tones, triggers, and step summaries', () => {
    expect(workflowStatusLabel('waiting_ask')).toBe('等待回答');
    expect(workflowStatusLabel('timed_out')).toBe('已超时');
    expect(workflowStatusTone('running')).toBe('busy');
    expect(workflowStatusTone('failed')).toBe('danger');
    expect(isTerminalWorkflowStatus('succeeded')).toBe(true);
    expect(isTerminalWorkflowStatus('waiting_ask')).toBe(false);
    expect(
      isActiveWorkflowRun({
        id: 'wr-a',
        workflowId: 'wf-a',
        status: 'queued'
      })
    ).toBe(true);
    expect(workflowTriggerLabel({ type: 'schedule' })).toBe('定时运行');
    expect(workflowTriggerLabel({ type: 'webhook' })).toBe('Webhook 触发');
    expect(workflowTriggerLabel({ type: 'pr' })).toBe('PR 自动响应');
    expect(workflowTriggerLabel({ type: 'manual' })).toBe('手动启动');
    expect(
      summarizeWorkflowSteps([
        { id: 'a', type: 'ask', question: 'Q?' },
        { id: 'b', type: 'code', argv: ['true'] },
        { id: 'c', type: 'agent', prompt: 'do' }
      ])
    ).toBe('人工确认 → 代码 → 智能体');
    expect(formatWorkflowSchedule(null)).toBe('仅手动启动');
    expect(formatWorkflowSchedule(30)).toBe('每 30 秒');
    expect(formatWorkflowSchedule(120)).toBe('每 2 分钟');
    expect(
      summarizeWorkflowSteps([
        {
          id: 'fanout',
          type: 'parallel',
          failureMode: 'collect',
          steps: [
            { id: 'a', type: 'code', argv: ['true'] },
            { id: 'b', type: 'code', argv: ['true'] }
          ]
        }
      ])
    ).toBe('并行组(2)');
  });

  it('maps API error codes to Chinese while preserving diagnostic detail', () => {
    const error = Object.assign(new Error('workflow_failed (500)'), {
      code: 'workflow_failed',
      status: 500
    });
    expect(workflowErrorText(error)).toContain('工作流操作失败');
    expect(workflowErrorText(error)).toContain('workflow_failed');
    expect(
      workflowErrorText(
        Object.assign(new Error('reason_required (400)'), {
          code: 'reason_required'
        })
      )
    ).toContain('必须填写理由');
    expect(
      workflowErrorText(
        Object.assign(new Error('unknown_code (500)：internal detail'), {
          code: 'unknown_code'
        })
      )
    ).toMatch(/^操作没有完成/);
    const networkError = workflowErrorText(new TypeError('Failed to fetch'));
    expect(networkError).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(networkError).not.toContain('Failed to fetch');
    expect(workflowErrorText('Load failed')).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(workflowErrorText('workflow_failed: persisted failure')).toContain('工作流操作失败');
  });

  it('parses valid JSON steps and rejects shell code strings or missing fields', () => {
    const valid = parseWorkflowStepsJson(
      JSON.stringify([
        { id: 'ask', type: 'ask', question: '确认？', options: ['是', '否'] },
        { id: 'code', type: 'code', argv: ['python3', '-V'] },
        { id: 'agent', type: 'agent', prompt: '检查仓库' }
      ])
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.steps).toHaveLength(3);

    expect(parseWorkflowStepsJson('{bad').ok).toBe(false);
    expect(parseWorkflowStepsJson('[]').ok).toBe(false);
    expect(parseWorkflowStepsJson(JSON.stringify([{ type: 'unknown' }])).ok).toBe(false);
    expect(parseWorkflowStepsJson(JSON.stringify([{ type: 'code', command: 'echo hi' }])).ok).toBe(
      false
    );
    const badCodeStep = parseWorkflowStepsJson(
      JSON.stringify([{ type: 'code', command: 'echo hi' }])
    );
    expect(!badCodeStep.ok && badCodeStep.error).toContain('命令参数列表（argv）');
    expect(parseWorkflowStepsJson(JSON.stringify([{ type: 'agent', prompt: ' ' }])).ok).toBe(false);
    expect(
      parseWorkflowStepsJson(JSON.stringify([{ type: 'ask', question: 'Q', options: [1] }])).ok
    ).toBe(false);
    expect(
      parseWorkflowStepsJson(
        JSON.stringify([{ type: 'ask', question: 'Q', requiredReason: 'yes' }])
      ).ok
    ).toBe(false);
    expect(parseWorkflowStepsJson(PARALLEL_WORKFLOW_STEPS_TEMPLATE).ok).toBe(true);
    expect(parseWorkflowStepsJson(BRANCH_WORKFLOW_STEPS_TEMPLATE).ok).toBe(true);
    expect(
      parseWorkflowStepsJson(
        JSON.stringify([
          {
            id: 'group',
            type: 'parallel',
            steps: [{ id: 'bad', type: 'ask', question: 'Q?' }]
          }
        ])
      ).ok
    ).toBe(false);
    expect(
      parseWorkflowStepsJson(
        JSON.stringify([{ id: 'a', type: 'code', argv: ['true'], next: 'missing' }])
      ).ok
    ).toBe(false);
  });

  it('parses create form defaults and bounds optional numeric fields', () => {
    const result = parseWorkflowCreateForm({
      name: '  发布检查  ',
      description: ' 检查主分支 ',
      workspace: ' /workspace ',
      everySeconds: '60',
      timeoutSeconds: '120',
      maxConcurrency: '2',
      stepsJson: JSON.stringify([{ type: 'ask', question: '继续？' }])
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.body).toMatchObject({
        name: '发布检查',
        description: '检查主分支',
        workspace: '/workspace',
        everySeconds: 60,
        timeoutSeconds: 120,
        maxConcurrency: 2
      });
    }
    expect(
      parseWorkflowCreateForm({
        name: '',
        description: '',
        workspace: '',
        everySeconds: '',
        timeoutSeconds: '',
        maxConcurrency: '',
        stepsJson: '[]'
      }).ok
    ).toBe(false);
    const badNumber = parseWorkflowCreateForm({
      name: 'x',
      description: '',
      workspace: '',
      everySeconds: 'abc',
      timeoutSeconds: '',
      maxConcurrency: '',
      stepsJson: JSON.stringify([{ type: 'ask', question: 'Q' }])
    });
    expect(badNumber.ok).toBe(false);
    if (!badNumber.ok) expect(badNumber.error).toContain('整数');
  });

  it('parses PR trigger configuration and serializes definitions for editing', () => {
    const parsed = parseWorkflowPrTrigger(
      JSON.stringify({
        enabled: true,
        events: ['pull_request', 'check_run'],
        signals: ['failure'],
        branches: ['main']
      })
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toMatchObject({
        enabled: true,
        events: ['pull_request', 'check_run'],
        signals: ['failure'],
        branches: ['main']
      });
    }
    expect(parseWorkflowPrTrigger('{bad').ok).toBe(false);
    const badPrEvent = parseWorkflowPrTrigger(JSON.stringify({ events: ['not_real'] }));
    expect(!badPrEvent.ok && badPrEvent.error).toContain('触发事件（events）');
    expect(!badPrEvent.ok && badPrEvent.error).toContain('不支持');
    expect(summarizePrTrigger({ enabled: false })).toBe('未开启 PR 自动响应');
    expect(
      summarizePrTrigger({ enabled: true, events: ['pull_request'], signals: ['failure'] })
    ).toContain('PR 更新');
    expect(
      summarizePrTrigger({ enabled: true, events: ['pull_request'], signals: ['failure'] })
    ).toContain('检查失败');

    const form = workflowDefinitionToForm({
      id: 'wf-a',
      name: '发布',
      workspace: '/tmp/ws',
      everySeconds: 30,
      timeoutSeconds: 120,
      maxConcurrency: 2,
      steps: [{ id: 'one', type: 'ask', question: '继续？' }],
      prTrigger: { enabled: true, events: ['pull_request'] }
    });
    expect(form).toMatchObject({
      name: '发布',
      workspace: '/tmp/ws',
      everySeconds: '30',
      timeoutSeconds: '120',
      maxConcurrency: '2'
    });
    expect(form.prTriggerJson).toContain('pull_request');
    const edit = parseWorkflowCreateForm(form, 'edit');
    expect(edit.ok).toBe(true);
    if (edit.ok) {
      expect(edit.body.prTrigger).toMatchObject({
        enabled: true,
        events: ['pull_request']
      });
    }
    expect(
      appendWorkflowStepTemplate(
        JSON.stringify([{ id: 'one', type: 'code', argv: ['true'] }]),
        JSON.stringify([{ id: 'two', type: 'code', argv: ['true'] }])
      )
    ).toContain('"two"');
  });

  it('resolves custom answers with precedence and merges runs by id', () => {
    expect(answerFromWorkflowForm('选项', '  自定义  ')).toBe('自定义');
    expect(answerFromWorkflowForm('选项', '   ')).toBe('选项');
    const original: WorkflowRun[] = [
      { id: 'wr-1', workflowId: 'wf-1', status: 'queued' },
      { id: 'wr-2', workflowId: 'wf-1', status: 'running' }
    ];
    const updated = mergeWorkflowRun(original, {
      id: 'wr-1',
      workflowId: 'wf-1',
      status: 'succeeded'
    });
    expect(updated).toHaveLength(2);
    expect(updated[0].status).toBe('succeeded');
    const inserted = mergeWorkflowRun(updated, {
      id: 'wr-3',
      workflowId: 'wf-2',
      status: 'queued'
    });
    expect(inserted[0].id).toBe('wr-3');
  });

  it('labels retry triggers and decides which runs can be retried', () => {
    expect(workflowTriggerLabel({ type: 'retry' })).toBe('重试运行');
    const make = (status: string): WorkflowRun => ({ id: 'wr-x', workflowId: 'wf-x', status });
    expect(canRetryWorkflowRun(make('failed'))).toBe(true);
    expect(canRetryWorkflowRun(make('timed_out'))).toBe(true);
    expect(canRetryWorkflowRun(make('cancelled'))).toBe(true);
    expect(canRetryWorkflowRun(make('succeeded'))).toBe(false);
    expect(canRetryWorkflowRun(make('running'))).toBe(false);
    expect(canRetryWorkflowRun(make('waiting_ask'))).toBe(false);
    expect(canRetryWorkflowRun(null)).toBe(false);
    expect(
      workflowErrorText(Object.assign(new Error('run_not_terminal'), { code: 'run_not_terminal' }))
    ).toContain('先取消后再重试');
    expect(
      workflowErrorText(
        Object.assign(new Error('run_not_retryable'), { code: 'run_not_retryable' })
      )
    ).toContain('只有失败、超时或已取消的运行可以重试');
  });
});
