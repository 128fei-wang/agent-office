import { describe, expect, it } from 'vitest';
import {
  WORKTREE_STATUS_FILTERS,
  countWorktreeStatuses,
  filterWorktreeCards,
  formatWorktreeTime,
  groupCardsByWorkspace,
  isWorktreeStatus,
  matchesWorktreeStatus,
  prSummary,
  sortCards,
  statusLabel,
  statusReasonLabel,
  type WorktreeCardData,
  type WorktreeStatus,
  type WorktreeStatusFilter
} from './worktreeUtils';

function makeCard(overrides: Partial<WorktreeCardData> = {}): WorktreeCardData {
  return {
    id: 'card-1',
    codeRunId: 'cr-1',
    workspaceId: 'ws-1',
    title: '任务',
    status: 'working',
    ...overrides
  };
}

describe('worktreeUtils status helpers', () => {
  it('isWorktreeStatus 仅接受六种状态', () => {
    const valid: WorktreeStatus[] = ['working', 'blocked', 'review', 'done', 'failed', 'idle'];
    for (const status of valid) {
      expect(isWorktreeStatus(status)).toBe(true);
    }
    for (const invalid of ['', 'unknown', 'WORKING', 'pending', 'merged', 'idle ']) {
      expect(isWorktreeStatus(invalid)).toBe(false);
    }
  });

  it('statusLabel 映射全部中文标签', () => {
    expect(statusLabel('working')).toBe('进行中');
    expect(statusLabel('blocked')).toBe('需处理');
    expect(statusLabel('review')).toBe('待验收');
    expect(statusLabel('done')).toBe('已完成');
    expect(statusLabel('failed')).toBe('失败');
    expect(statusLabel('idle')).toBe('空闲');
  });

  it('statusReasonLabel 映射后端原因，未知或空返回空串', () => {
    const expected: Array<[string | undefined, string]> = [
      ['gate_open', '等待回答'],
      ['queued', '排队中'],
      ['starting', '启动中'],
      ['running', '运行中'],
      ['dispatch_failed', '启动或运行失败'],
      ['accepted', '已验收'],
      ['awaiting_acceptance', '等待验收'],
      ['pr_checks_failing', '检查失败'],
      ['pr_conflict', '合并冲突'],
      ['pr_changes_requested', '要求修改'],
      ['pr_merged', '已合并'],
      ['waiting', '等待输入'],
      ['waiting_input', '等待输入'],
      ['waiting_approval', '等待输入'],
      ['run_failed', '运行失败'],
      ['stopped', '已停止'],
      ['no_change_allowed', '只读任务无改动'],
      ['done', '已完成'],
      ['committed', '已提交'],
      ['unknown', ''],
      ['mystery_reason', ''],
      ['', ''],
      ['   ', ''],
      [undefined, '']
    ];
    for (const [reason, label] of expected) {
      expect(statusReasonLabel(reason)).toBe(label);
    }
  });
});

describe('worktreeUtils prSummary', () => {
  it('无 PR 返回空串', () => {
    expect(prSummary(makeCard())).toBe('');
    expect(prSummary(makeCard({ pr: null, prUrl: '' }))).toBe('');
    expect(prSummary(makeCard({ pr: undefined, prUrl: '   ' }))).toBe('');
  });

  it('只有 PR 链接或空 PR 信息时返回 PR 已创建', () => {
    expect(prSummary(makeCard({ prUrl: 'https://github.com/org/repo/pull/1' }))).toBe('PR 已创建');
    expect(prSummary(makeCard({ pr: { url: 'https://github.com/org/repo/pull/2' } }))).toBe(
      'PR 已创建'
    );
    expect(prSummary(makeCard({ pr: { state: 'OPEN' } }))).toBe('PR 已创建');
    expect(prSummary(makeCard({ pr: {} }))).toBe('PR 已创建');
  });

  it('展示检查通过与失败，失败优先', () => {
    expect(
      prSummary(
        makeCard({
          pr: { checks: { total: 3, passing: 2, failing: 0, pending: 1 } }
        })
      )
    ).toBe('检查 2/3 通过');
    expect(
      prSummary(
        makeCard({
          pr: { checks: { total: 3, passing: 1, failing: 1, pending: 1 } }
        })
      )
    ).toBe('检查 1 项失败');
    expect(
      prSummary(
        makeCard({
          pr: { checks: { total: 3, passing: 1, failing: 2 } }
        })
      )
    ).toBe('检查 2 项失败');
    expect(
      prSummary(
        makeCard({
          pr: {
            checks: null,
            failingChecks: [{ name: 'ci', status: 'completed', conclusion: 'failure' }]
          }
        })
      )
    ).toBe('检查 1 项失败');
  });

  it('checks 缺少 total 或 passing 时按已有字段推导', () => {
    expect(prSummary(makeCard({ pr: { checks: { passing: 2, pending: 1 } } }))).toBe(
      '检查 2/3 通过'
    );
    expect(prSummary(makeCard({ pr: { checks: { total: 4, pending: 1, skipped: 1 } } }))).toBe(
      '检查 2/4 通过'
    );
    expect(prSummary(makeCard({ pr: { checks: { total: 0, failing: 0 } } }))).toBe('PR 已创建');
  });

  it('展示冲突、要求修改、合并、关闭', () => {
    expect(prSummary(makeCard({ pr: { mergeable: 'CONFLICTING' } }))).toBe('有冲突');
    expect(prSummary(makeCard({ pr: { mergeable: 'conflicting' } }))).toBe('有冲突');
    expect(prSummary(makeCard({ pr: { reviewDecision: 'CHANGES_REQUESTED' } }))).toBe('要求修改');
    expect(prSummary(makeCard({ pr: { state: 'MERGED' } }))).toBe('已合并');
    expect(prSummary(makeCard({ pr: { state: 'CLOSED' } }))).toBe('已关闭');
    expect(prSummary(makeCard({ pr: { state: 'OPEN', mergeable: 'MERGEABLE' } }))).toBe(
      'PR 已创建'
    );
  });

  it('冲突/要求修改/已合并/已关闭优先于检查通过摘要，检查失败最优先', () => {
    const base = makeCard({
      pr: {
        state: 'OPEN',
        mergeable: 'MERGEABLE',
        checks: { total: 3, passing: 2, failing: 0, pending: 1 }
      }
    });
    const basePr = base.pr || {};
    expect(prSummary(base)).toBe('检查 2/3 通过');
    expect(prSummary({ ...base, pr: { ...basePr, mergeable: 'CONFLICTING' } })).toBe('有冲突');
    expect(prSummary({ ...base, pr: { ...basePr, reviewDecision: 'CHANGES_REQUESTED' } })).toBe(
      '要求修改'
    );
    expect(prSummary({ ...base, pr: { ...basePr, state: 'MERGED' } })).toBe('已合并');
    expect(prSummary({ ...base, pr: { ...basePr, state: 'CLOSED' } })).toBe('已关闭');
    expect(
      prSummary({
        ...base,
        pr: { ...basePr, state: 'MERGED', checks: { total: 3, passing: 1, failing: 1 } }
      })
    ).toBe('检查 1 项失败');
  });
});

describe('worktreeUtils sortCards', () => {
  it('按 blocked/review/working/failed/done/idle 权重排序', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'idle', status: 'idle', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'done', status: 'done', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'failed', status: 'failed', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'working', status: 'working', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'review', status: 'review', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'blocked', status: 'blocked', updatedAt: '2026-12-20T01:00:00Z' })
    ];
    const sorted = sortCards(cards);
    expect(sorted.map((card) => card.id)).toEqual([
      'blocked',
      'review',
      'working',
      'failed',
      'done',
      'idle'
    ]);
  });

  it('同权重按 updatedAt||createdAt 倒序且不修改入参', () => {
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 'old',
        status: 'working',
        updatedAt: '2026-12-20T01:00:00Z',
        createdAt: '2026-12-19T01:00:00Z'
      }),
      makeCard({
        id: 'created-newer',
        status: 'working',
        createdAt: '2026-12-20T05:00:00Z'
      }),
      makeCard({
        id: 'updated-newer',
        status: 'working',
        updatedAt: '2026-12-20T03:00:00Z',
        createdAt: '2026-12-18T01:00:00Z'
      }),
      makeCard({ id: 'invalid-time', status: 'working', updatedAt: 'not-a-date' })
    ];
    const snapshot = cards.map((card) => card.id);
    const sorted = sortCards(cards);
    expect(sorted.map((card) => card.id)).toEqual([
      'created-newer',
      'updated-newer',
      'old',
      'invalid-time'
    ]);
    expect(cards.map((card) => card.id)).toEqual(snapshot);
    expect(sorted).not.toBe(cards);
  });
});

describe('worktreeUtils groupCardsByWorkspace', () => {
  it('组按 workspaces 顺序排列，未知工作区放最后，组内按 sortCards 排序', () => {
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 'ws-a-idle',
        workspaceId: 'ws-a',
        workspaceName: '卡片里的旧名称',
        status: 'idle',
        updatedAt: '2026-12-20T05:00:00Z'
      }),
      makeCard({
        id: 'ws-unknown',
        workspaceId: 'ws-z',
        workspaceName: '临时工作区',
        status: 'working',
        updatedAt: '2026-12-20T02:00:00Z'
      }),
      makeCard({
        id: 'ws-b',
        workspaceId: 'ws-b',
        workspaceName: '卡片 B',
        status: 'working',
        updatedAt: '2026-12-20T01:00:00Z'
      }),
      makeCard({
        id: 'ws-a-review',
        workspaceId: 'ws-a',
        workspaceName: '卡片里的旧名称',
        status: 'review',
        updatedAt: '2026-12-20T03:00:00Z'
      }),
      makeCard({
        id: 'ws-x',
        workspaceId: 'ws-x',
        status: 'blocked',
        updatedAt: '2026-12-20T04:00:00Z'
      })
    ];
    const workspaces = [
      { id: 'ws-b', name: '工作区 B' },
      { id: 'ws-a', name: '工作区 A' },
      { id: 'ws-empty', name: '空工作区' }
    ];
    const snapshot = cards.map((card) => card.id);
    const groups = groupCardsByWorkspace(cards, workspaces);
    expect(groups.map((group) => group.workspaceId)).toEqual(['ws-b', 'ws-a', 'ws-z', 'ws-x']);
    expect(groups.map((group) => group.workspaceName)).toEqual([
      '工作区 B',
      '工作区 A',
      '临时工作区',
      'ws-x'
    ]);
    expect(groups[1].cards.map((card) => card.id)).toEqual(['ws-a-review', 'ws-a-idle']);
    expect(groups[0].cards).toHaveLength(1);
    expect(cards.map((card) => card.id)).toEqual(snapshot);
  });

  it('未传 workspaces 时按首次出现顺序分组', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'c1', workspaceId: 'ws-2', status: 'idle' }),
      makeCard({ id: 'c2', workspaceId: 'ws-1', status: 'blocked' }),
      makeCard({ id: 'c3', workspaceId: 'ws-2', status: 'working' })
    ];
    const groups = groupCardsByWorkspace(cards);
    expect(groups.map((group) => group.workspaceId)).toEqual(['ws-2', 'ws-1']);
    expect(groups[0].cards.map((card) => card.id)).toEqual(['c3', 'c1']);
    expect(groups[1].cards.map((card) => card.id)).toEqual(['c2']);
    expect(groups[0].workspaceName).toBe('ws-2');
  });

  it('空列表返回空分组', () => {
    expect(groupCardsByWorkspace([], [{ id: 'ws-1', name: '一' }])).toEqual([]);
  });
});

describe('worktreeUtils status filters', () => {
  it('WORKTREE_STATUS_FILTERS 定义五个筛选项', () => {
    expect(WORKTREE_STATUS_FILTERS.map((item) => item.id)).toEqual([
      'all',
      'review',
      'working',
      'failed',
      'done'
    ]);
    expect(WORKTREE_STATUS_FILTERS.map((item) => item.label)).toEqual([
      '全部',
      '待验收',
      '进行中',
      '失败',
      '已完成'
    ]);
  });

  it('matchesWorktreeStatus 按状态归类', () => {
    const cases: Array<[WorktreeStatus, Record<WorktreeStatusFilter, boolean>]> = [
      ['working', { all: true, review: false, working: true, failed: false, done: false }],
      ['blocked', { all: true, review: false, working: true, failed: false, done: false }],
      ['idle', { all: true, review: false, working: true, failed: false, done: false }],
      ['review', { all: true, review: true, working: false, failed: false, done: false }],
      ['failed', { all: true, review: false, working: false, failed: true, done: false }],
      ['done', { all: true, review: false, working: false, failed: false, done: true }]
    ];
    for (const [status, expected] of cases) {
      const card = makeCard({ status });
      for (const filter of Object.keys(expected) as WorktreeStatusFilter[]) {
        expect(matchesWorktreeStatus(card, filter)).toBe(expected[filter]);
      }
    }
  });

  it('countWorktreeStatuses 计数，blocked/idle 计入 working', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'c1', status: 'working' }),
      makeCard({ id: 'c2', status: 'blocked' }),
      makeCard({ id: 'c3', status: 'idle' }),
      makeCard({ id: 'c4', status: 'review' }),
      makeCard({ id: 'c5', status: 'review' }),
      makeCard({ id: 'c6', status: 'failed' }),
      makeCard({ id: 'c7', status: 'done' })
    ];
    expect(countWorktreeStatuses(cards)).toEqual({
      all: 7,
      review: 2,
      working: 3,
      failed: 1,
      done: 1
    });
    expect(countWorktreeStatuses([])).toEqual({
      all: 0,
      review: 0,
      working: 0,
      failed: 0,
      done: 0
    });
  });

  it('filterWorktreeCards 组合状态与查询过滤', () => {
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 'review-auth',
        status: 'review',
        title: 'Fix Login Flow',
        branch: 'feat/Auth-Refresh',
        agentName: 'Claude',
        agentKind: 'claude'
      }),
      makeCard({
        id: 'review-other',
        status: 'review',
        title: '更新文档',
        branch: 'docs/readme',
        agentName: 'Codex',
        agentKind: 'codex'
      }),
      makeCard({
        id: 'working-auth',
        status: 'working',
        title: 'Auth worker',
        branch: 'feat/auth-session',
        agentName: 'Claude',
        agentKind: 'claude'
      }),
      makeCard({
        id: 'failed-auth',
        status: 'failed',
        title: 'Auth failed run',
        branch: 'feat/auth-retry',
        agentName: 'WorkBuddy',
        agentKind: 'workbuddy'
      })
    ];

    expect(filterWorktreeCards(cards, { status: 'all', query: '' }).map((c) => c.id)).toEqual([
      'review-auth',
      'review-other',
      'working-auth',
      'failed-auth'
    ]);
    expect(filterWorktreeCards(cards, { status: 'all', query: '   ' }).map((c) => c.id)).toEqual([
      'review-auth',
      'review-other',
      'working-auth',
      'failed-auth'
    ]);

    // 标题、分支、Agent 名称/类型均大小写不敏感
    expect(filterWorktreeCards(cards, { status: 'all', query: 'login' }).map((c) => c.id)).toEqual([
      'review-auth'
    ]);
    expect(
      filterWorktreeCards(cards, { status: 'review', query: 'AUTH-REFRESH' }).map((c) => c.id)
    ).toEqual(['review-auth']);
    expect(filterWorktreeCards(cards, { status: 'all', query: 'claude' }).map((c) => c.id)).toEqual(
      ['review-auth', 'working-auth']
    );
    expect(
      filterWorktreeCards(cards, { status: 'failed', query: 'WORKBUDDY' }).map((c) => c.id)
    ).toEqual(['failed-auth']);

    // 状态与查询同时生效，不匹配返回空
    expect(filterWorktreeCards(cards, { status: 'done', query: 'auth' })).toEqual([]);
    expect(filterWorktreeCards(cards, { status: 'review', query: 'feat/auth-session' })).toEqual(
      []
    );
    expect(
      filterWorktreeCards(cards, { status: 'working', query: 'feat/auth-refresh' }).map((c) => c.id)
    ).toEqual([]);
    expect(filterWorktreeCards(cards, { status: 'working', query: 'no-match' })).toEqual([]);
    // 输入非法字符不崩溃，返回空
    expect(filterWorktreeCards(cards, { status: 'all', query: '.*' })).toEqual([]);
  });
});

describe('worktreeUtils formatWorktreeTime', () => {
  const now = Date.parse('2026-12-21T12:00:00.000Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('无效或空时间返回空串', () => {
    expect(formatWorktreeTime(undefined, now)).toBe('');
    expect(formatWorktreeTime('', now)).toBe('');
    expect(formatWorktreeTime('   ', now)).toBe('');
    expect(formatWorktreeTime('not-a-date', now)).toBe('');
  });

  it('按刚刚/分钟/小时/天分段', () => {
    expect(formatWorktreeTime(ago(30_000), now)).toBe('刚刚');
    expect(formatWorktreeTime(ago(59_999), now)).toBe('刚刚');
    expect(formatWorktreeTime(ago(60_000), now)).toBe('1 分钟前');
    expect(formatWorktreeTime(ago(5 * 60_000 + 20_000), now)).toBe('5 分钟前');
    expect(formatWorktreeTime(ago(59 * 60_000 + 59_000), now)).toBe('59 分钟前');
    expect(formatWorktreeTime(ago(60 * 60_000), now)).toBe('1 小时前');
    expect(formatWorktreeTime(ago(23 * 3_600_000 + 59 * 60_000), now)).toBe('23 小时前');
    expect(formatWorktreeTime(ago(24 * 3_600_000), now)).toBe('1 天前');
    expect(formatWorktreeTime(ago(3 * 86_400_000 + 5 * 3_600_000), now)).toBe('3 天前');
  });

  it('未来时间按刚刚处理', () => {
    expect(formatWorktreeTime(new Date(now + 30_000).toISOString(), now)).toBe('刚刚');
  });
});
