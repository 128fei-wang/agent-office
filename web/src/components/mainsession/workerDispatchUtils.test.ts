import { describe, expect, it } from 'vitest';
import type { AgentRuntimeInfo, DispatchAgentSessionWorkerResponse } from '../../api/types';
import {
  PERMISSION_OPTIONS,
  agentReadinessView,
  buildWorkerDispatchPayload,
  defaultWorkerDispatchDraft,
  formatDispatchSuccess,
  formatWorkerDispatchError,
  validateWorkerDispatchDraft,
  type WorkerDispatchDraft
} from './workerDispatchUtils';

function makeAgent(overrides: Record<string, unknown> = {}): AgentRuntimeInfo {
  return {
    id: 'claude',
    name: 'Claude Code',
    found: true,
    available: true,
    state: 'ready',
    command: '/usr/local/bin/claude --print',
    version: '2.1.0',
    path: '/usr/local/bin/claude',
    reason: '',
    ...overrides
  } as AgentRuntimeInfo;
}

function makeDraft(overrides: Partial<WorkerDispatchDraft> = {}): WorkerDispatchDraft {
  return {
    title: '修复登录',
    spec: '补充回归测试并确认构建通过',
    agentKind: 'claude',
    permissionMode: 'auto-edits',
    model: '',
    baseBranch: '',
    ...overrides
  };
}

describe('Worker Agent 就绪视图', () => {
  it('按六种 state 返回中文状态与可选性，并要求 ready/unknown 带 command', () => {
    expect(agentReadinessView(makeAgent())).toEqual({
      selectable: true,
      statusLabel: '已就绪',
      stateLabel: '已就绪'
    });
    expect(
      agentReadinessView(makeAgent({ state: 'not_installed', found: false, available: false }))
    ).toEqual({
      selectable: false,
      statusLabel: '未安装',
      stateLabel: '未安装'
    });
    expect(
      agentReadinessView(makeAgent({ state: 'needs_login', found: true, available: false }))
    ).toEqual({
      selectable: false,
      statusLabel: '需要登录',
      stateLabel: '需要登录'
    });
    expect(
      agentReadinessView(makeAgent({ state: 'version_unusable', found: true, available: false }))
    ).toEqual({
      selectable: false,
      statusLabel: '版本不可用',
      stateLabel: '版本不可用'
    });
    expect(
      agentReadinessView(makeAgent({ state: 'permission_denied', found: true, available: false }))
    ).toEqual({
      selectable: false,
      statusLabel: '无权限',
      stateLabel: '无权限'
    });
    expect(
      agentReadinessView(makeAgent({ state: 'unknown', found: true, available: true }))
    ).toEqual({
      selectable: true,
      statusLabel: '可用（未验证登录）',
      stateLabel: '可用（未验证登录）'
    });

    expect(agentReadinessView(makeAgent({ command: '' })).selectable).toBe(false);
    expect(agentReadinessView(makeAgent({ state: 'unknown', found: false })).selectable).toBe(
      false
    );
    expect(
      agentReadinessView(makeAgent({ state: 'unknown', found: true, command: '' })).selectable
    ).toBe(false);
  });

  it('兼容无 state 的旧接口，按 available/found/command 推断 ready/not_installed', () => {
    const ready = makeAgent({
      state: undefined,
      found: true,
      available: true,
      command: '/usr/local/bin/claude'
    });
    const missing = makeAgent({
      state: undefined,
      found: false,
      available: false,
      command: ''
    });
    const incompatible = makeAgent({
      state: undefined,
      found: true,
      available: false,
      command: '/usr/local/bin/claude'
    });

    expect(agentReadinessView(ready)).toEqual({
      selectable: true,
      statusLabel: '已就绪',
      stateLabel: '已就绪'
    });
    expect(agentReadinessView(missing)).toEqual({
      selectable: false,
      statusLabel: '未安装',
      stateLabel: '未安装'
    });
    expect(agentReadinessView(incompatible)).toEqual({
      selectable: false,
      statusLabel: '未安装',
      stateLabel: '未安装'
    });
  });
});

describe('defaultWorkerDispatchDraft', () => {
  const claude = makeAgent({ id: 'claude', name: 'Claude Code' });
  const codex = makeAgent({
    id: 'codex',
    name: 'Codex CLI',
    state: 'ready',
    command: '/opt/homebrew/bin/codex exec'
  });
  const gemini = makeAgent({
    id: 'gemini',
    name: 'Gemini CLI',
    state: 'unknown',
    found: true,
    available: true,
    command: '/usr/local/bin/gemini'
  });
  const needsLogin = makeAgent({
    id: 'login-only',
    name: '需要登录',
    state: 'needs_login',
    available: false
  });
  const noCommand = makeAgent({
    id: 'no-command',
    name: '缺少命令',
    state: 'ready',
    command: ''
  });

  it('优先选择可选列表中的 defaultAgentKind，否则回退首个可选 Agent', () => {
    const agents = [needsLogin, noCommand, claude, codex, gemini];

    expect(defaultWorkerDispatchDraft(agents, 'gemini')).toEqual({
      title: '',
      spec: '',
      agentKind: 'gemini',
      permissionMode: 'auto-edits',
      model: '',
      baseBranch: ''
    });
    expect(defaultWorkerDispatchDraft(agents, 'needs-login').agentKind).toBe('claude');
    expect(defaultWorkerDispatchDraft(agents).agentKind).toBe('claude');
    expect(defaultWorkerDispatchDraft([needsLogin, noCommand], 'no-command').agentKind).toBe('');
    expect(defaultWorkerDispatchDraft([], 'claude').agentKind).toBe('');
  });
});

describe('validateWorkerDispatchDraft', () => {
  it('合法草稿返回空对象，并允许 120 字标题与 8000 字说明边界', () => {
    expect(validateWorkerDispatchDraft(makeDraft())).toEqual({});
    expect(
      validateWorkerDispatchDraft(
        makeDraft({
          title: 'x'.repeat(120),
          spec: 'y'.repeat(8000),
          model: 'meta/llama-3.1_70b@q8:latest+v1',
          baseBranch: 'origin/dev'
        })
      )
    ).toEqual({});
  });

  it('校验标题、说明、Agent 与 Model 字段', () => {
    expect(
      validateWorkerDispatchDraft(
        makeDraft({
          title: '   ',
          spec: '\n',
          agentKind: '',
          model: 'bad model',
          baseBranch: 'feature/foo bar'
        })
      )
    ).toEqual({
      title: '请填写任务标题',
      spec: '请填写任务说明',
      agentKind: '请选择可用的 Agent',
      model: '模型名称格式不正确，最多 200 个字符，且需以字母或数字开头',
      baseBranch: 'Base 分支不能包含空白字符'
    });

    expect(
      validateWorkerDispatchDraft(
        makeDraft({
          title: 'x'.repeat(121),
          spec: 'y'.repeat(8001),
          model: '-starts-with-dash'
        })
      )
    ).toMatchObject({
      title: '任务标题不能超过 120 个字符',
      spec: '任务说明不能超过 8000 个字符',
      model: '模型名称格式不正确，最多 200 个字符，且需以字母或数字开头'
    });
    expect(validateWorkerDispatchDraft(makeDraft({ model: 'a'.repeat(201) })).model).toBe(
      '模型名称格式不正确，最多 200 个字符，且需以字母或数字开头'
    );
  });

  it('校验 Base 分支长度与合法字符', () => {
    expect(validateWorkerDispatchDraft(makeDraft({ baseBranch: 'a'.repeat(201) })).baseBranch).toBe(
      'Base 分支不能超过 200 个字符'
    );
    expect(
      validateWorkerDispatchDraft(makeDraft({ baseBranch: 'feature/foo$bar' })).baseBranch
    ).toBe('Base 分支仅支持字母、数字、点、下划线、斜杠和连字符');
    expect(validateWorkerDispatchDraft(makeDraft({ baseBranch: 'release/v1.2_rc-3' }))).toEqual({});
  });
});

describe('buildWorkerDispatchPayload', () => {
  it('清理首尾空白，只携带非空可选字段', () => {
    expect(
      buildWorkerDispatchPayload(
        makeDraft({
          title: '  修复登录  ',
          spec: '\n 补充测试 \n',
          agentKind: ' codex ',
          permissionMode: ' supervised ',
          model: '  gpt-5 ',
          baseBranch: ' origin/dev '
        })
      )
    ).toEqual({
      title: '修复登录',
      spec: '补充测试',
      agentKind: 'codex',
      permissionMode: 'supervised',
      model: 'gpt-5',
      baseBranch: 'origin/dev'
    });

    expect(
      buildWorkerDispatchPayload(
        makeDraft({
          model: '   ',
          baseBranch: '\t'
        })
      )
    ).toEqual({
      title: '修复登录',
      spec: '补充回归测试并确认构建通过',
      agentKind: 'claude',
      permissionMode: 'auto-edits'
    });
  });
});

describe('formatWorkerDispatchError', () => {
  const mappings: Array<[string, string]> = [
    ['invalid_worker_request', '任务信息不完整，请检查标题与说明'],
    ['agent_unavailable', '所选 Agent 当前不可用，请在设置中检查'],
    ['agent_needs_login', '所选 Agent 尚未登录，请先在设置中登录或配置 Provider 密钥'],
    ['workspace_required', '当前会话未关联工作区，无法派 Worker'],
    ['session_archived', '已归档会话不能派 Worker'],
    ['concurrency_limit', '当前并发已满，请等待运行中的 Worker 完成后再派'],
    ['provider_not_configured', 'Provider 未配置密钥，无法启动 Worker'],
    ['worker_start_failed', 'Worker 启动失败，请查看详情或重试'],
    ['worker_service_unavailable', 'Worker 服务暂不可用'],
    ['orchestration_unavailable', '编排服务暂不可用']
  ];

  it('从 Error/响应对象读取 message、code、status 并映射全部已知错误码', () => {
    for (const [code, expected] of mappings) {
      const error = Object.assign(new Error(`HTTP failure ${code}`), {
        status: 409,
        code
      });
      expect(formatWorkerDispatchError(error, '兜底错误')).toBe(expected);
      expect(
        formatWorkerDispatchError({ status: 400, code, message: 'raw message' }, '兜底错误')
      ).toBe(expected);
    }
  });

  it('支持 ApiError payload 与消息内的错误码，否则返回消息本身或 fallback', () => {
    expect(
      formatWorkerDispatchError(
        {
          status: 409,
          message: 'active worker limit reached',
          payload: { code: 'concurrency_limit' }
        },
        '兜底错误'
      )
    ).toBe('当前并发已满，请等待运行中的 Worker 完成后再派');
    expect(
      formatWorkerDispatchError(new Error('agent_unavailable (400)：未检测到 Agent'), '兜底错误')
    ).toBe('所选 Agent 当前不可用，请在设置中检查');
    expect(formatWorkerDispatchError({ message: '自定义错误' }, '兜底错误')).toBe('自定义错误');
    expect(formatWorkerDispatchError(new Error(''), '请稍后重试')).toBe('请稍后重试');
    expect(formatWorkerDispatchError({}, '请稍后重试')).toBe('请稍后重试');
  });
});

describe('formatDispatchSuccess 与权限选项', () => {
  function makeResult(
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
      task: { id: 'otask-1', title: '修复登录', status: 'dispatched' },
      dispatch: { id: 'disp-1', agentName: 'Claude Code' },
      codeRun: { id: 'cr-1', branch: 'ao/worker-fix' },
      ...overrides
    };
  }

  it('优先展示 Agent 名与分支，缺省时回退标题与 runId 短码', () => {
    expect(formatDispatchSuccess(makeResult())).toBe('已派发 Worker：Claude Code（ao/worker-fix）');
    expect(
      formatDispatchSuccess(
        makeResult({
          dispatch: {},
          codeRun: {}
        })
      )
    ).toBe('已派发 Worker：修复登录（7dc80208）');
  });

  it('权限模式选项保持顺序、值与提示文案', () => {
    expect(PERMISSION_OPTIONS).toEqual([
      {
        value: 'auto-edits',
        label: '自动编辑（推荐）',
        hint: '自动接受文件编辑，其余操作仍按策略确认'
      },
      {
        value: 'supervised',
        label: '每次操作前确认',
        hint: '每个工具/命令都先询问'
      },
      {
        value: 'auto',
        label: '自动',
        hint: '更少打断，适合熟悉的仓库'
      }
    ]);
  });
});
