import { describe, expect, it } from 'vitest';
import {
  buildDeliverySummary,
  buildReworkFeedback,
  deliveryScopeLabel,
  deliveryStatusLabel,
  formatTail,
  latestVerdict,
  normalizeDelivery,
  reworkBudgetText,
  shortSha,
  verdictLabel,
  verdictTone,
  type DeliveryData,
  type DeliveryVerdict
} from './deliveryUtils';

type DeliveryOverrides = {
  target?: Partial<DeliveryData['target']>;
  diff?: Partial<DeliveryData['diff']>;
  checks?: Partial<Omit<DeliveryData['checks'], 'tests'>> & {
    tests?: Partial<DeliveryData['checks']['tests']>;
  };
  comments?: Partial<DeliveryData['comments']>;
  annotations?: Partial<DeliveryData['annotations']>;
  verdicts?: DeliveryVerdict[];
  rework?: Partial<DeliveryData['rework']>;
  evidence?: DeliveryData['evidence'];
  actions?: DeliveryData['actions'];
};

function makeDelivery(overrides: DeliveryOverrides = {}): DeliveryData {
  return {
    target: {
      codeRunId: 'cr-123',
      workspaceId: 'ws-1',
      title: '修复登录回跳',
      agentKind: 'claude',
      model: 'claude-opus-5',
      status: 'review',
      branch: 'ao/cr-123',
      worktree: '/tmp/wt',
      createdAt: '2026-12-23T01:00:00Z',
      endedAt: '2026-12-23T02:00:00Z',
      mainSessionId: 'ms-1',
      ...overrides.target
    },
    diff: {
      scope: 'turn',
      files: ['src/login.ts', 'src/session.ts'],
      filesChanged: 2,
      additions: 10,
      deletions: 3,
      truncated: false,
      ...overrides.diff
    },
    checks: {
      commit: 'abcdef1234567890abcdef1234567890abcdef12',
      pushedAt: '2026-12-23T02:10:00Z',
      pushedRemote: 'origin',
      prUrl: 'https://github.com/org/repo/pull/7',
      prWatch: null,
      ...overrides.checks,
      tests: {
        command: 'pnpm test',
        outputTail: 'all tests passed',
        ...overrides.checks?.tests
      }
    },
    comments: { total: 3, open: 1, sent: 2, ...overrides.comments },
    annotations: { count: 4, ...overrides.annotations },
    verdicts: overrides.verdicts ?? [],
    rework: { attempts: 0, max: 3, history: [], ...overrides.rework },
    evidence: overrides.evidence ?? [{ id: 'diff', label: '改动', value: '2 个文件 +10 -3' }],
    actions: overrides.actions ?? [{ id: 'copy_summary', label: '复制摘要' }]
  };
}

describe('deliveryUtils labels', () => {
  it('deliveryStatusLabel 映射已知状态，未知状态原样返回', () => {
    expect(deliveryStatusLabel('review')).toBe('待验收');
    expect(deliveryStatusLabel('done')).toBe('已完成');
    expect(deliveryStatusLabel('failed')).toBe('失败');
    expect(deliveryStatusLabel('waiting_approval')).toBe('待验收');
    expect(deliveryStatusLabel('working')).toBe('进行中');
    expect(deliveryStatusLabel('blocked')).toBe('已阻塞');
    expect(deliveryStatusLabel('idle')).toBe('空闲');
    expect(deliveryStatusLabel('mystery')).toBe('mystery');
    expect(deliveryStatusLabel('')).toBe('');
  });

  it('deliveryScopeLabel 映射四种 scope，未知 scope 原样返回', () => {
    expect(deliveryScopeLabel('turn')).toBe('本轮改动');
    expect(deliveryScopeLabel('uncommitted')).toBe('未提交');
    expect(deliveryScopeLabel('branch')).toBe('分支');
    expect(deliveryScopeLabel('commit')).toBe('Commit');
    expect(deliveryScopeLabel('other')).toBe('other');
    expect(deliveryScopeLabel('')).toBe('');
  });
});

describe('deliveryUtils shortSha / formatTail', () => {
  it('shortSha 至少 8 位取前 8 位，短串保持原样', () => {
    expect(shortSha('abcdef1234567890abcdef1234567890abcdef12')).toBe('abcdef12');
    expect(shortSha('12345678')).toBe('12345678');
    expect(shortSha('1234567')).toBe('1234567');
    expect(shortSha('  abcdef123456  ')).toBe('abcdef12');
    expect(shortSha('')).toBe('');
    expect(shortSha('   ')).toBe('');
  });

  it('formatTail 保留末尾 max 个字符，默认 1200', () => {
    expect(formatTail('')).toBe('');
    expect(formatTail('short tail')).toBe('short tail');
    expect(formatTail('abcdefghij', 4)).toBe('ghij');
    expect(formatTail('abcdefghij', 20)).toBe('abcdefghij');
    expect(formatTail('abcdef', 0)).toBe('');
    expect(formatTail('abcdef', -3)).toBe('');

    const long = 'a'.repeat(500) + 'TAIL' + 'b'.repeat(1000);
    expect(formatTail(long)).toHaveLength(1200);
    expect(formatTail(long)).toBe(long.slice(-1200));
    expect(formatTail(long).endsWith('b'.repeat(1000))).toBe(true);
  });
});

describe('deliveryUtils normalizeDelivery', () => {
  it('非对象输入或 delivery 包装为空时返回 null', () => {
    expect(normalizeDelivery(null)).toBeNull();
    expect(normalizeDelivery(undefined)).toBeNull();
    expect(normalizeDelivery('garbage')).toBeNull();
    expect(normalizeDelivery(42)).toBeNull();
    expect(normalizeDelivery([])).toBeNull();
    expect(normalizeDelivery(true)).toBeNull();
    expect(normalizeDelivery({ ok: true, delivery: null })).toBeNull();
    expect(normalizeDelivery({ ok: true, delivery: 'garbage' })).toBeNull();
  });

  it('空对象安全降级为完整默认结构', () => {
    expect(normalizeDelivery({})).toEqual({
      target: {
        codeRunId: '',
        workspaceId: '',
        title: '',
        agentKind: '',
        model: '',
        status: '',
        branch: '',
        worktree: '',
        createdAt: '',
        endedAt: '',
        mainSessionId: ''
      },
      diff: {
        scope: '',
        files: [],
        filesChanged: 0,
        additions: 0,
        deletions: 0,
        truncated: false
      },
      checks: {
        commit: '',
        pushedAt: '',
        pushedRemote: '',
        prUrl: '',
        prWatch: null,
        tests: { command: '', outputTail: '' }
      },
      comments: { total: 0, open: 0, sent: 0 },
      annotations: { count: 0 },
      verdicts: [],
      rework: { attempts: 0, max: 0, history: [] },
      evidence: [],
      actions: []
    });
  });

  it('完整字段原样归一化，支持 {ok, delivery} 包装且保留 outputTail 空白', () => {
    const raw = {
      ok: true,
      delivery: {
        target: {
          codeRunId: ' cr-9 ',
          workspaceId: 'ws-9',
          title: ' 修复回跳 ',
          agentKind: 'claude',
          model: 'claude-opus-5',
          status: 'review',
          branch: ' ao/cr-9 ',
          worktree: '/tmp/wt-9',
          createdAt: '2026-12-23T01:00:00Z',
          endedAt: '2026-12-23T02:00:00Z',
          mainSessionId: 'ms-9'
        },
        diff: {
          scope: 'turn',
          files: ['src/a.ts', ' src/b.ts '],
          filesChanged: 2,
          additions: 12,
          deletions: 4,
          truncated: true
        },
        checks: {
          commit: ' abcdef1234567890 ',
          pushedAt: '2026-12-23T02:10:00Z',
          pushedRemote: 'origin',
          prUrl: ' https://github.com/org/repo/pull/9 ',
          prWatch: {
            id: 'pw-1',
            prUrl: 'https://github.com/org/repo/pull/9',
            enabled: true,
            lastActionAt: '2026-12-23T02:30:00Z',
            lastActionInfo: { fingerprint: 'abc', attempts: 2 },
            lastError: ' 需要处理 '
          },
          tests: { command: ' pnpm test ', outputTail: '  line1\nline2  ' }
        },
        comments: { total: 5, open: 2, sent: 2 },
        annotations: { count: 3 },
        verdicts: [
          {
            id: ' v-1 ',
            verdict: ' request_changes ',
            summary: ' 缺少边界测试 ',
            findings: [
              { severity: 'major', file: ' src/a.js ', line: 3, body: ' 请补充空输入测试 ' },
              { severity: '', file: '', line: -1, body: '' }
            ],
            provider: ' openai ',
            model: ' gpt-4o ',
            tokensIn: 120.9,
            tokensOut: 80,
            createdAt: ' 2026-12-23T03:00:00Z '
          }
        ],
        rework: {
          attempts: 1,
          max: 3,
          budgetTokens: 200000,
          spentTokens: 1234.7,
          escalated: false,
          escalatedAt: ' 2026-12-23T04:00:00Z ',
          history: [{ at: '2026-12-23T03:00:00Z', newCodeRunId: 'cr-2' }]
        },
        evidence: [{ id: 'diff', label: '改动', value: '2 个文件 +12 -4' }],
        actions: [
          { id: 'copy_summary', label: '复制摘要' },
          { id: 'open_worker', label: '查看 Worker 详情' },
          { id: 'open_pr', label: '打开 PR', url: 'https://github.com/org/repo/pull/9' }
        ]
      }
    };
    const normalized = normalizeDelivery(raw);
    expect(normalized).not.toBeNull();
    expect(normalized?.target).toEqual({
      codeRunId: 'cr-9',
      workspaceId: 'ws-9',
      title: '修复回跳',
      agentKind: 'claude',
      model: 'claude-opus-5',
      status: 'review',
      branch: 'ao/cr-9',
      worktree: '/tmp/wt-9',
      createdAt: '2026-12-23T01:00:00Z',
      endedAt: '2026-12-23T02:00:00Z',
      mainSessionId: 'ms-9'
    });
    expect(normalized?.diff).toEqual({
      scope: 'turn',
      files: ['src/a.ts', 'src/b.ts'],
      filesChanged: 2,
      additions: 12,
      deletions: 4,
      truncated: true
    });
    expect(normalized?.checks).toEqual({
      commit: 'abcdef1234567890',
      pushedAt: '2026-12-23T02:10:00Z',
      pushedRemote: 'origin',
      prUrl: 'https://github.com/org/repo/pull/9',
      prWatch: {
        id: 'pw-1',
        prUrl: 'https://github.com/org/repo/pull/9',
        enabled: true,
        lastActionAt: '2026-12-23T02:30:00Z',
        lastActionInfo: { fingerprint: 'abc', attempts: 2 },
        lastError: '需要处理'
      },
      tests: { command: 'pnpm test', outputTail: '  line1\nline2  ' }
    });
    expect(normalized?.comments).toEqual({ total: 5, open: 2, sent: 2 });
    expect(normalized?.annotations).toEqual({ count: 3 });
    expect(normalized?.verdicts).toEqual([
      {
        id: 'v-1',
        verdict: 'request_changes',
        summary: '缺少边界测试',
        findings: [{ severity: 'major', file: 'src/a.js', line: 3, body: '请补充空输入测试' }],
        provider: 'openai',
        model: 'gpt-4o',
        tokensIn: 120,
        tokensOut: 80,
        createdAt: '2026-12-23T03:00:00Z'
      }
    ]);
    expect(normalized?.rework).toEqual({
      attempts: 1,
      max: 3,
      history: [{ at: '2026-12-23T03:00:00Z', newCodeRunId: 'cr-2' }],
      budgetTokens: 200000,
      spentTokens: 1234,
      escalated: false,
      escalatedAt: '2026-12-23T04:00:00Z'
    });
    expect(normalized?.evidence).toEqual([{ id: 'diff', label: '改动', value: '2 个文件 +12 -4' }]);
    expect(normalized?.actions).toEqual([
      { id: 'copy_summary', label: '复制摘要' },
      { id: 'open_worker', label: '查看 Worker 详情' },
      { id: 'open_pr', label: '打开 PR', url: 'https://github.com/org/repo/pull/9' }
    ]);
  });

  it('垃圾字段逐项降级：非数字归零、非数组归空、假值不误判', () => {
    const raw = {
      target: 'bad',
      diff: {
        scope: 9,
        files: ['src/a.ts', 42, '', '   ', null, ' src/b.ts ', { path: 'x' }],
        filesChanged: -2,
        additions: '8',
        deletions: Number.NaN,
        truncated: 'true'
      },
      checks: {
        commit: 123,
        pushedAt: ' 2026-12-23T02:00:00Z ',
        pushedRemote: null,
        prUrl: 7,
        prWatch: 'nope',
        tests: 'bad'
      },
      comments: { total: 2.9, open: Number.POSITIVE_INFINITY, sent: -1 },
      annotations: { count: '3' },
      verdicts: 'bad',
      rework: {
        attempts: 1.8,
        max: '3',
        maxAttempts: '3',
        budgetTokens: 'bad',
        spentTokens: -5,
        escalated: 'true',
        escalatedAt: 123,
        history: 'bad'
      },
      evidence: [
        null,
        'x',
        { id: 'e1', label: ' 改动 ', value: ' 3 个文件 ' },
        { id: '', label: '', value: '' },
        { id: 5 },
        12
      ],
      actions: [
        null,
        { id: ' open_worker ', label: ' 查看 ' },
        { id: 'open_pr', url: 123 },
        { label: '' },
        'x'
      ]
    };
    const normalized = normalizeDelivery(raw);
    expect(normalized).not.toBeNull();
    expect(normalized?.target.title).toBe('');
    expect(normalized?.target.codeRunId).toBe('');
    expect(normalized?.diff).toEqual({
      scope: '',
      files: ['src/a.ts', 'src/b.ts'],
      filesChanged: 0,
      additions: 0,
      deletions: 0,
      truncated: false
    });
    expect(normalized?.checks).toEqual({
      commit: '',
      pushedAt: '2026-12-23T02:00:00Z',
      pushedRemote: '',
      prUrl: '',
      prWatch: null,
      tests: { command: '', outputTail: '' }
    });
    expect(normalized?.comments).toEqual({ total: 2, open: 0, sent: 0 });
    expect(normalized?.annotations).toEqual({ count: 0 });
    expect(normalized?.verdicts).toEqual([]);
    expect(normalized?.rework).toEqual({ attempts: 1, max: 0, history: [] });
    expect(normalized?.evidence).toEqual([{ id: 'e1', label: '改动', value: '3 个文件' }]);
    expect(normalized?.actions).toEqual([
      { id: 'open_worker', label: '查看' },
      { id: 'open_pr', label: '' }
    ]);
  });

  it('verdicts 逐项规范化并丢弃非对象与空记录，findings 安全降级', () => {
    const normalized = normalizeDelivery({
      verdicts: [
        null,
        'bad',
        {},
        {
          id: 'v-1',
          verdict: 'approve',
          summary: '没有问题',
          findings: 'bad',
          tokensIn: -1,
          tokensOut: '9'
        },
        {
          id: 'v-2',
          verdict: 'comment',
          findings: [
            null,
            'bad',
            { severity: 'minor', file: 'a.ts', line: '7', body: '建议改写' },
            {}
          ]
        }
      ],
      rework: {
        attempts: 2,
        maxAttempts: 4,
        budgetTokens: 1000,
        spentTokens: 0,
        escalated: true,
        escalatedAt: ' 2026-12-23T05:00:00Z ',
        history: [null, 'bad', { at: '2026-12-23T05:00:00Z', error: '启动失败' }]
      }
    });
    expect(normalized?.verdicts).toEqual([
      {
        id: 'v-1',
        verdict: 'approve',
        summary: '没有问题',
        findings: [],
        provider: '',
        model: '',
        tokensIn: 0,
        tokensOut: 0,
        createdAt: ''
      },
      {
        id: 'v-2',
        verdict: 'comment',
        summary: '',
        findings: [{ severity: 'minor', file: 'a.ts', line: 7, body: '建议改写' }],
        provider: '',
        model: '',
        tokensIn: 0,
        tokensOut: 0,
        createdAt: ''
      }
    ]);
    expect(normalized?.rework).toEqual({
      attempts: 2,
      max: 4,
      history: [{ at: '2026-12-23T05:00:00Z', error: '启动失败' }],
      budgetTokens: 1000,
      spentTokens: 0,
      escalated: true,
      escalatedAt: '2026-12-23T05:00:00Z'
    });
  });

  it('rework 新字段缺省或非法时安全省略，max 可回退 maxAttempts', () => {
    const normalized = normalizeDelivery({
      rework: {
        attempts: 0,
        budgetTokens: Number.NaN,
        spentTokens: '12',
        escalated: 'false',
        escalatedAt: 123
      }
    });
    expect(normalized?.rework).toEqual({ attempts: 0, max: 0, history: [] });

    const fallback = normalizeDelivery({ rework: { maxAttempts: 3 } });
    expect(fallback?.rework.max).toBe(3);
  });

  it('prWatch 字段按布尔/对象严格归一化', () => {
    const fromGarbage = normalizeDelivery({
      checks: {
        prWatch: { enabled: 'true', lastActionInfo: [1, 2, 3], lastError: null }
      }
    });
    expect(fromGarbage?.checks.prWatch).toEqual({
      id: '',
      prUrl: '',
      enabled: false,
      lastActionAt: '',
      lastActionInfo: {},
      lastError: ''
    });

    const fromEmptyObject = normalizeDelivery({ checks: { prWatch: {} } });
    expect(fromEmptyObject?.checks.prWatch).not.toBeNull();
    expect(fromEmptyObject?.checks.prWatch?.enabled).toBe(false);
  });
});

describe('deliveryUtils verdict and rework helpers', () => {
  const verdict: DeliveryVerdict = {
    id: 'v-1',
    verdict: 'request_changes',
    summary: '缺少边界测试',
    findings: [
      { severity: 'major', file: 'src/a.js', line: 3, body: '请补充空输入测试' },
      { severity: 'minor', file: 'src/b.js', line: 0, body: '命名可更清晰' }
    ],
    provider: 'openai',
    model: 'gpt-4o',
    tokensIn: 120,
    tokensOut: 80,
    createdAt: '2026-12-23T03:00:00Z'
  };

  it('verdictLabel 映射三种 verdict，支持对象与字符串输入', () => {
    expect(verdictLabel({ ...verdict, verdict: 'approve' })).toBe('通过');
    expect(verdictLabel({ ...verdict, verdict: 'request_changes' })).toBe('需修改');
    expect(verdictLabel({ ...verdict, verdict: 'comment' })).toBe('有建议');
    expect(verdictLabel(' approve ')).toBe('通过');
    expect(verdictLabel('REQUEST_CHANGES')).toBe('需修改');
    expect(verdictLabel('comment')).toBe('有建议');
    expect(verdictLabel('mystery')).toBe('mystery');
    expect(verdictLabel(undefined)).toBe('未知');
  });

  it('verdictTone 映射 verdict 到既有 tone', () => {
    expect(verdictTone('approve')).toBe('success');
    expect(verdictTone({ ...verdict, verdict: 'request_changes' })).toBe('danger');
    expect(verdictTone('comment')).toBe('warn');
    expect(verdictTone('mystery')).toBe('neutral');
    expect(verdictTone(null)).toBe('neutral');
  });

  it('reworkBudgetText 输出预算文案并在缺省时降级', () => {
    expect(reworkBudgetText({ spentTokens: 120, budgetTokens: 200000 })).toBe(
      '已用 120 / 200000 tokens'
    );
    expect(reworkBudgetText({ spentTokens: 120 })).toBe('已用 120 tokens');
    expect(reworkBudgetText({})).toBe('已用 0 tokens');
    expect(reworkBudgetText({ spentTokens: 0, budgetTokens: 0 })).toBe('已用 0 / 0 tokens');
    expect(reworkBudgetText(undefined)).toBe('已用 0 tokens');
  });

  it('latestVerdict 返回最后一条，空数组返回 null', () => {
    const older: DeliveryVerdict = {
      ...verdict,
      id: 'v-0',
      verdict: 'approve',
      createdAt: '2026-12-23T02:00:00Z'
    };
    expect(latestVerdict([])).toBeNull();
    expect(latestVerdict(undefined)).toBeNull();
    expect(latestVerdict([older, verdict])).toBe(verdict);
  });

  it('buildReworkFeedback 拼接 summary 与 findings 纯文本', () => {
    expect(buildReworkFeedback(verdict)).toBe(
      [
        '缺少边界测试',
        '[major] src/a.js:3 请补充空输入测试',
        '[minor] src/b.js:0 命名可更清晰'
      ].join('\n')
    );
    expect(buildReworkFeedback({ ...verdict, summary: '  仅摘要  ', findings: [] })).toBe('仅摘要');
    expect(
      buildReworkFeedback({
        ...verdict,
        summary: '',
        findings: [{ severity: 'critical', file: 'x.ts', line: 9, body: '修复崩溃' }]
      })
    ).toBe('[critical] x.ts:9 修复崩溃');
    expect(buildReworkFeedback({ ...verdict, summary: '', findings: [] })).toBe('');
    expect(buildReworkFeedback(null)).toBe('');
  });
});

describe('deliveryUtils buildDeliverySummary', () => {
  it('输出完整多行纯文本摘要', () => {
    const summary = buildDeliverySummary(makeDelivery());
    expect(summary).toBe(
      [
        '交付卡 · 修复登录回跳',
        'Run: cr-123 · 分支 ao/cr-123 · 状态 待验收',
        '改动：2 个文件 +10 -3',
        '测试：pnpm test',
        'Commit：abcdef12',
        'PR：https://github.com/org/repo/pull/7',
        '评论：共 3 · 待处理 1 · 已送达 2',
        '批注：4 条'
      ].join('\n')
    );
    expect(summary.split('\n')).toHaveLength(8);
  });

  it('缺省字段使用约定文案', () => {
    const summary = buildDeliverySummary(
      makeDelivery({
        target: { title: '', codeRunId: 'cr-9', branch: '', status: '' },
        diff: { filesChanged: 0, additions: 0, deletions: 0 },
        checks: {
          commit: '',
          prUrl: '',
          tests: { command: '', outputTail: '' }
        },
        comments: { total: 0, open: 0, sent: 0 },
        annotations: { count: 0 }
      })
    );
    expect(summary).toBe(
      [
        '交付卡 · cr-9',
        'Run: cr-9 · 分支 — · 状态 未知',
        '改动：0 个文件 +0 -0',
        '测试：未记录测试命令',
        'Commit：未提交',
        'PR：未创建 PR',
        '评论：共 0 · 待处理 0 · 已送达 0',
        '批注：0 条'
      ].join('\n')
    );
  });

  it('短 commit 原样展示，未知状态原样展示', () => {
    const summary = buildDeliverySummary(
      makeDelivery({
        target: { status: 'paused' },
        checks: { commit: 'abc123', prUrl: '', tests: { command: '', outputTail: '' } }
      })
    );
    expect(summary).toContain('状态 paused');
    expect(summary).toContain('Commit：abc123');
  });
});
