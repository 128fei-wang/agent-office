import { describe, expect, it } from 'vitest';
import {
  RACE_MAX_AGENTS,
  RACE_MIN_AGENTS,
  RACE_PROMPT_MAX,
  buildRaceRequest,
  raceComboKey,
  raceErrorMessage,
  summarizeRaceResult,
  validateRaceDraft,
  type RaceAgentDraft,
  type RaceResult
} from './raceUtils';

function draft(overrides: Partial<RaceAgentDraft> = {}): RaceAgentDraft {
  return {
    agentKind: 'claude',
    ...overrides
  };
}

describe('raceUtils 常量与 raceComboKey', () => {
  it('导出与后端一致的竞速边界常量', () => {
    expect(RACE_MIN_AGENTS).toBe(2);
    expect(RACE_MAX_AGENTS).toBe(4);
    expect(RACE_PROMPT_MAX).toBe(8000);
  });

  it('按 agentKind|model|effort|permissionMode 拼接组合键，缺省字段为空串', () => {
    expect(raceComboKey(draft())).toBe('claude|||');
    expect(
      raceComboKey({
        agentKind: 'claude',
        model: 'claude-opus',
        effort: 'high',
        permissionMode: 'supervised'
      })
    ).toBe('claude|claude-opus|high|supervised');
    expect(
      raceComboKey({
        agentKind: 'codex',
        model: 'gpt-5',
        permissionMode: 'auto-edits'
      })
    ).toBe('codex|gpt-5||auto-edits');
  });
});

describe('validateRaceDraft', () => {
  const twoAgents = [draft({ agentKind: 'claude' }), draft({ agentKind: 'codex' })];
  const validBase = {
    workspaceId: 'ws-1',
    prompt: '修复登录',
    agents: twoAgents
  };

  it('合法草稿返回空串，并允许 8000 字符与 2/4 个 Agent 边界', () => {
    expect(validateRaceDraft(validBase)).toBe('');
    expect(validateRaceDraft({ ...validBase, prompt: 'x'.repeat(8000) })).toBe('');
    expect(validateRaceDraft({ ...validBase, prompt: `  ${'x'.repeat(8000)}  ` })).toBe('');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({ agentKind: 'a' }),
          draft({ agentKind: 'b' }),
          draft({ agentKind: 'c' }),
          draft({ agentKind: 'd' })
        ]
      })
    ).toBe('');
  });

  it('校验工作区与题目：缺失、空白、超长', () => {
    expect(validateRaceDraft({ ...validBase, workspaceId: undefined })).toBe('请选择工作区');
    expect(validateRaceDraft({ ...validBase, workspaceId: '   ' })).toBe('请选择工作区');
    expect(validateRaceDraft({ ...validBase, prompt: '' })).toBe('请填写竞速题目');
    expect(validateRaceDraft({ ...validBase, prompt: ' \n\t ' })).toBe('请填写竞速题目');
    expect(validateRaceDraft({ ...validBase, prompt: 'x'.repeat(8001) })).toBe(
      '题目不能超过 8000 个字符'
    );
  });

  it('校验 Agent 数量：少于 2、超过 4、或没有任何可用 Agent', () => {
    expect(validateRaceDraft({ ...validBase, agents: [] })).toBe('请至少选择 2 个 Agent');
    expect(validateRaceDraft({ ...validBase, agents: [draft()] })).toBe('请至少选择 2 个 Agent');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [draft({ agentKind: '' }), draft({ agentKind: '   ' })]
      })
    ).toBe('请至少选择 2 个 Agent');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({ agentKind: 'a' }),
          draft({ agentKind: 'b' }),
          draft({ agentKind: 'c' }),
          draft({ agentKind: 'd' }),
          draft({ agentKind: 'e' })
        ]
      })
    ).toBe('最多选择 4 个 Agent');
  });

  it('同一 Agent 组合重复时报错，模型/effort/权限不同则允许', () => {
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [draft({ agentKind: 'claude' }), draft({ agentKind: 'claude' })]
      })
    ).toBe('同一 Agent 组合不能重复');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({
            agentKind: 'claude',
            model: 'opus',
            effort: 'high',
            permissionMode: 'supervised'
          }),
          draft({
            agentKind: 'claude',
            model: 'opus',
            effort: 'high',
            permissionMode: 'supervised'
          })
        ]
      })
    ).toBe('同一 Agent 组合不能重复');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({ agentKind: 'claude', model: 'opus', effort: 'high' }),
          draft({ agentKind: 'claude', model: 'sonnet', effort: 'high' })
        ]
      })
    ).toBe('');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({ agentKind: 'claude', model: 'opus', effort: 'high' }),
          draft({ agentKind: 'claude', model: 'opus', effort: 'low' })
        ]
      })
    ).toBe('');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({ agentKind: 'claude', model: 'opus' }),
          draft({ agentKind: 'claude', model: 'opus', permissionMode: 'supervised' })
        ]
      })
    ).toBe('');
  });

  it('重复判定忽略首尾空白与 Agent 大小写，并视缺省权限为 auto-edits', () => {
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [
          draft({ agentKind: 'claude', model: 'opus', effort: 'high' }),
          draft({
            agentKind: ' claude ',
            model: ' opus ',
            effort: ' high ',
            permissionMode: 'auto-edits'
          })
        ]
      })
    ).toBe('同一 Agent 组合不能重复');
    expect(
      validateRaceDraft({
        ...validBase,
        agents: [draft({ agentKind: 'Claude' }), draft({ agentKind: 'claude' })]
      })
    ).toBe('同一 Agent 组合不能重复');
  });
});

describe('buildRaceRequest', () => {
  it('trim 工作区与题目，清理 Agent 字段并省略空 model/effort', () => {
    expect(
      buildRaceRequest({
        workspaceId: '  ws-1  ',
        prompt: '\n  修复登录  \n',
        agents: [
          {
            agentKind: ' claude ',
            model: '  claude-opus  ',
            effort: ' high ',
            permissionMode: ' supervised '
          },
          {
            agentKind: 'codex',
            model: '   ',
            effort: '',
            permissionMode: 'auto-edits'
          }
        ]
      })
    ).toEqual({
      workspaceId: 'ws-1',
      prompt: '修复登录',
      agents: [
        {
          agentKind: 'claude',
          model: 'claude-opus',
          effort: 'high',
          permissionMode: 'supervised'
        },
        {
          agentKind: 'codex',
          permissionMode: 'auto-edits'
        }
      ]
    });
  });

  it('permissionMode 缺省为 auto-edits，空 model/effort 不出现', () => {
    const request = buildRaceRequest({
      workspaceId: 'ws-1',
      prompt: '题目',
      agents: [
        { agentKind: 'claude' },
        { agentKind: 'codex', effort: 'low', model: undefined, permissionMode: '   ' }
      ]
    });
    expect(request.agents).toEqual([
      { agentKind: 'claude', permissionMode: 'auto-edits' },
      { agentKind: 'codex', effort: 'low', permissionMode: 'auto-edits' }
    ]);
    expect('model' in request.agents[0]).toBe(false);
    expect('effort' in request.agents[0]).toBe(false);
  });
});

describe('summarizeRaceResult', () => {
  it('全部成功时给出数量摘要并可附 run.id', () => {
    expect(
      summarizeRaceResult({
        items: [{ agentKind: 'claude' }, { agentKind: 'codex' }],
        count: 2
      })
    ).toBe('已启动 2 个竞速 Worker');
    expect(
      summarizeRaceResult({
        run: { id: 'run-abc123' },
        items: [{ agentKind: 'claude' }, { agentKind: 'codex' }]
      })
    ).toBe('已启动 2 个竞速 Worker（run-abc123）');
    expect(
      summarizeRaceResult({
        run: { id: '  run-xyz  ' },
        items: [
          { agentKind: 'claude', error: '' },
          { agentKind: 'codex', error: '   ' }
        ]
      })
    ).toBe('已启动 2 个竞速 Worker（run-xyz）');
  });

  it('存在失败项时统计成功与失败数量', () => {
    expect(
      summarizeRaceResult({
        run: { id: 'run-9f8e' },
        items: [
          { agentKind: 'claude', codeRunId: 'cr-1' },
          { agentKind: 'codex', error: '工作区初始化失败' }
        ]
      })
    ).toBe('已启动 1 个竞速 Worker，1 个启动失败（run-9f8e）');
    expect(
      summarizeRaceResult({
        items: [{ agentKind: 'a' }, { agentKind: 'b' }, { agentKind: 'c', error: 'boom' }]
      })
    ).toBe('已启动 2 个竞速 Worker，1 个启动失败');
  });

  it('0 成功时显示竞速未启动', () => {
    expect(summarizeRaceResult({ items: [{ error: '失败 1' }, { error: '失败 2' }] })).toBe(
      '竞速未启动'
    );
    expect(
      summarizeRaceResult({
        run: { id: 'run-empty' },
        count: 0,
        items: [{ agentKind: 'claude', error: '失败' }]
      })
    ).toBe('竞速未启动（run-empty）');
    expect(summarizeRaceResult({})).toBe('竞速未启动');
    expect(summarizeRaceResult({ count: 0 })).toBe('竞速未启动');
  });

  it('没有 items 时回退到 count 字段', () => {
    expect(summarizeRaceResult({ count: 3 })).toBe('已启动 3 个竞速 Worker');
    expect(summarizeRaceResult({ run: { id: 'run-count' }, count: 1 })).toBe(
      '已启动 1 个竞速 Worker（run-count）'
    );
  });
});

describe('raceErrorMessage', () => {
  it('提取 Error.message、字符串与 { error } 字段并去除首尾空白', () => {
    expect(raceErrorMessage(new Error('  竞速服务暂不可用  '))).toBe('竞速服务暂不可用');
    expect(raceErrorMessage('  自定义错误 ')).toBe('自定义错误');
    expect(raceErrorMessage({ error: '  工作区不存在 ' })).toBe('工作区不存在');
    expect(raceErrorMessage({ error: '错误码', message: '备用消息' })).toBe('错误码');
    expect(raceErrorMessage({ message: '备用消息' })).toBe('备用消息');
    expect(raceErrorMessage({ payload: { error: '嵌套错误' } })).toBe('嵌套错误');
  });

  it('无法提取时返回中文兜底文案', () => {
    expect(raceErrorMessage(new Error(''))).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage(new Error('   '))).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage('   ')).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage({})).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage({ error: '', message: '  ' })).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage(null)).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage(undefined)).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage(42)).toBe('启动竞速失败，请重试');
    expect(raceErrorMessage([])).toBe('启动竞速失败，请重试');
  });
});

describe('RaceResult 类型兼容', () => {
  it('允许最小结果对象与完整结果对象', () => {
    const minimal: RaceResult = {};
    const full: RaceResult = {
      run: { id: 'run-1', objective: '修复登录', status: 'running' },
      items: [
        {
          agentKind: 'claude',
          agentName: 'Claude Code',
          status: 'running',
          taskId: 'otask-1',
          dispatchId: 'disp-1',
          codeRunId: 'cr-1',
          error: ''
        }
      ],
      count: 1
    };
    expect(summarizeRaceResult(minimal)).toBe('竞速未启动');
    expect(summarizeRaceResult(full)).toBe('已启动 1 个竞速 Worker（run-1）');
  });
});
