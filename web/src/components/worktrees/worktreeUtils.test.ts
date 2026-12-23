import { describe, expect, it } from 'vitest';
import {
  WORKTREE_FILTER_QUERY_MAX,
  WORKTREE_FILTER_STORAGE_KEY,
  WORKTREE_SORT_OPTIONS,
  WORKTREE_STATUS_FILTERS,
  WORKTREE_STATUS_PRIORITY,
  countWorktreeStatuses,
  defaultWorktreeFilterState,
  filterWorktreeCards,
  formatWorktreeTime,
  groupCardsByWorkspace,
  isWorktreeStatus,
  loadWorktreeFilterState,
  matchesWorktreeStatus,
  normalizeWorktreeFilterState,
  prSummary,
  saveWorktreeFilterState,
  sortCards,
  sortWorktreeCards,
  statusLabel,
  statusReasonLabel,
  type WorktreeCardData,
  type WorktreeSortMode,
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

describe('worktreeUtils sortWorktreeCards', () => {
  it('导出排序选项与状态优先级契约', () => {
    expect(WORKTREE_SORT_OPTIONS).toEqual([
      { id: 'recent', label: '最近更新' },
      { id: 'status', label: '状态优先' },
      { id: 'title', label: '名称' }
    ]);
    expect(WORKTREE_STATUS_PRIORITY).toEqual({
      review: 0,
      blocked: 1,
      failed: 2,
      working: 3,
      idle: 4,
      done: 5
    });
  });

  it('recent：updatedAt 缺失回退 endedAt/createdAt，无效日期为 0，同值稳定', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'tie-a', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({
        id: 'ended-fallback',
        createdAt: '2026-12-19T01:00:00Z',
        endedAt: '2026-12-20T04:00:00Z'
      }),
      makeCard({ id: 'created-fallback', createdAt: '2026-12-20T02:00:00Z' }),
      makeCard({ id: 'latest', updatedAt: '2026-12-20T06:00:00Z' }),
      makeCard({
        id: 'invalid-updated',
        updatedAt: 'not-a-date',
        endedAt: '2026-12-20T05:00:00Z'
      }),
      makeCard({ id: 'no-time' }),
      makeCard({ id: 'tie-b', updatedAt: '2026-12-20T01:00:00Z' })
    ];
    const snapshot = cards.map((card) => card.id);
    const sorted = sortWorktreeCards(cards, 'recent');
    expect(sorted.map((card) => card.id)).toEqual([
      'latest',
      'ended-fallback',
      'created-fallback',
      'tie-a',
      'tie-b',
      'invalid-updated',
      'no-time'
    ]);
    expect(cards.map((card) => card.id)).toEqual(snapshot);
    expect(sorted).not.toBe(cards);
  });

  it('status：按 review/blocked/failed/working/idle/done 升序，同档按最近更新', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'done', status: 'done', updatedAt: '2026-12-20T09:00:00Z' }),
      makeCard({ id: 'idle-old', status: 'idle', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'working', status: 'working', updatedAt: '2026-12-20T08:00:00Z' }),
      makeCard({ id: 'failed', status: 'failed', updatedAt: '2026-12-20T07:00:00Z' }),
      makeCard({ id: 'blocked', status: 'blocked', updatedAt: '2026-12-20T06:00:00Z' }),
      makeCard({ id: 'review-old', status: 'review', updatedAt: '2026-12-20T02:00:00Z' }),
      makeCard({ id: 'review-new', status: 'review', updatedAt: '2026-12-20T05:00:00Z' }),
      makeCard({ id: 'idle-new', status: 'idle', updatedAt: '2026-12-20T04:00:00Z' })
    ];
    const snapshot = cards.map((card) => card.id);
    const sorted = sortWorktreeCards(cards, 'status');
    expect(sorted.map((card) => card.id)).toEqual([
      'review-new',
      'review-old',
      'blocked',
      'failed',
      'working',
      'idle-new',
      'idle-old',
      'done'
    ]);
    expect(cards.map((card) => card.id)).toEqual(snapshot);
  });

  it('status：同档同时间保持原顺序', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'r1', status: 'review', updatedAt: '2026-12-20T02:00:00Z' }),
      makeCard({ id: 'r2', status: 'review', updatedAt: '2026-12-20T02:00:00Z' }),
      makeCard({ id: 'r3', status: 'review' })
    ];
    expect(sortWorktreeCards(cards, 'status').map((card) => card.id)).toEqual(['r1', 'r2', 'r3']);
  });

  it('title：中文/数字按 zh-Hans-CN numeric 排序，空标题排最后且稳定', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'empty', title: '' }),
      makeCard({ id: 'task-10', title: '任务 10' }),
      makeCard({ id: 'apple', title: 'Apple' }),
      makeCard({ id: 'blank', title: '   ' }),
      makeCard({ id: 'task-2', title: '任务 2' }),
      makeCard({ id: 'zh-a', title: '啊任务' }),
      makeCard({ id: 'zh-b', title: '波任务' }),
      makeCard({ id: 'task-1', title: '任务 1' }),
      makeCard({ id: 'dup-1', title: '任务 1' })
    ];
    const snapshot = cards.map((card) => card.id);
    const ids = sortWorktreeCards(cards, 'title').map((card) => card.id);
    expect(ids.indexOf('task-1')).toBeLessThan(ids.indexOf('task-2'));
    expect(ids.indexOf('task-2')).toBeLessThan(ids.indexOf('task-10'));
    expect(ids.indexOf('zh-a')).toBeLessThan(ids.indexOf('zh-b'));
    expect(ids.indexOf('zh-b')).toBeLessThan(ids.indexOf('task-1'));
    expect(ids.indexOf('apple')).toBeLessThan(ids.indexOf('empty'));
    expect(ids.slice(-2)).toEqual(['empty', 'blank']);
    expect(ids.indexOf('dup-1')).toBe(ids.indexOf('task-1') + 1);
    expect(cards.map((card) => card.id)).toEqual(snapshot);
  });

  it('未知 mode 返回浅拷贝原顺序，不修改入参', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'b', title: 'B', status: 'done' }),
      makeCard({ id: 'a', title: 'A', status: 'review' })
    ];
    const sorted = sortWorktreeCards(cards, 'unknown' as WorktreeSortMode);
    expect(sorted).not.toBe(cards);
    expect(sorted.map((card) => card.id)).toEqual(['b', 'a']);
    expect(sorted[0]).toBe(cards[0]);
  });

  it('三种模式均不修改入参', () => {
    for (const mode of ['recent', 'status', 'title'] as WorktreeSortMode[]) {
      const cards: WorktreeCardData[] = [
        makeCard({ id: 'x', title: '乙', status: 'done', updatedAt: '2026-12-20T01:00:00Z' }),
        makeCard({ id: 'y', title: '甲', status: 'review', updatedAt: '2026-12-20T03:00:00Z' })
      ];
      const snapshot = cards.map((card) => ({ ...card }));
      sortWorktreeCards(cards, mode);
      expect(cards).toEqual(snapshot);
    }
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

  it('filterWorktreeCards 搜索中文状态标签', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'review-card', status: 'review', title: 'A' }),
      makeCard({ id: 'failed-card', status: 'failed', title: 'B' }),
      makeCard({ id: 'done-card', status: 'done', title: 'C' }),
      makeCard({ id: 'working-card', status: 'working', title: 'D' })
    ];

    expect(filterWorktreeCards(cards, { status: 'all', query: '待验收' }).map((c) => c.id)).toEqual(
      ['review-card']
    );
    expect(filterWorktreeCards(cards, { status: 'all', query: '失败' }).map((c) => c.id)).toEqual([
      'failed-card'
    ]);
    expect(filterWorktreeCards(cards, { status: 'all', query: '已完成' }).map((c) => c.id)).toEqual(
      ['done-card']
    );
    expect(filterWorktreeCards(cards, { status: 'all', query: '进行中' }).map((c) => c.id)).toEqual(
      ['working-card']
    );

    // chip 状态过滤与状态标签搜索叠加
    expect(
      filterWorktreeCards(cards, { status: 'review', query: '待验收' }).map((c) => c.id)
    ).toEqual(['review-card']);
    expect(filterWorktreeCards(cards, { status: 'failed', query: '待验收' })).toEqual([]);
    expect(filterWorktreeCards(cards, { status: 'done', query: '失败' })).toEqual([]);
  });

  it('filterWorktreeCards 搜索模型名', () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'opus-card', status: 'working', title: 'A', model: 'opus-4' }),
      makeCard({ id: 'sonnet-card', status: 'review', title: 'B', model: 'sonnet-4.5' }),
      makeCard({ id: 'no-model-card', status: 'idle', title: 'C' })
    ];

    expect(filterWorktreeCards(cards, { status: 'all', query: 'opus' }).map((c) => c.id)).toEqual([
      'opus-card'
    ]);
    expect(filterWorktreeCards(cards, { status: 'all', query: 'OPUS-4' }).map((c) => c.id)).toEqual(
      ['opus-card']
    );
    expect(filterWorktreeCards(cards, { status: 'all', query: 'sonnet' }).map((c) => c.id)).toEqual(
      ['sonnet-card']
    );
    // 模型名与状态 chip 叠加
    expect(filterWorktreeCards(cards, { status: 'review', query: 'opus' })).toEqual([]);
    expect(
      filterWorktreeCards(cards, { status: 'all', query: '  opus  ' }).map((c) => c.id)
    ).toEqual(['opus-card']);
  });
});

describe('worktreeUtils filter persistence', () => {
  function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map<string, string>(Object.entries(initial));
    return {
      getItem: (key: string) => (data.has(key) ? (data.get(key) as string) : null),
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      }
    };
  }

  it('defaultWorktreeFilterState 返回全部 + 空搜索 + 最近更新', () => {
    expect(defaultWorktreeFilterState()).toEqual({ status: 'all', query: '', sort: 'recent' });
    expect(defaultWorktreeFilterState()).not.toBe(defaultWorktreeFilterState());
  });

  it('normalizeWorktreeFilterState 解析合法状态、查询与排序', () => {
    expect(normalizeWorktreeFilterState({ status: 'review', query: 'feat' })).toEqual({
      status: 'review',
      query: 'feat',
      sort: 'recent'
    });
    expect(
      normalizeWorktreeFilterState({ status: 'done', query: '  hello  ', sort: 'title' })
    ).toEqual({
      status: 'done',
      query: 'hello',
      sort: 'title'
    });
    expect(normalizeWorktreeFilterState({ status: 'working', query: '', sort: 'status' })).toEqual({
      status: 'working',
      query: '',
      sort: 'status'
    });
    for (const filter of WORKTREE_STATUS_FILTERS) {
      expect(normalizeWorktreeFilterState({ status: filter.id, query: '' }).status).toBe(filter.id);
    }
  });

  it('normalizeWorktreeFilterState 旧存储缺 sort 或非法 sort 回退 recent', () => {
    expect(normalizeWorktreeFilterState({ status: 'review', query: 'x' })).toEqual({
      status: 'review',
      query: 'x',
      sort: 'recent'
    });
    for (const bad of ['bogus', '', 'RECENT', 42, null, undefined, {}]) {
      expect(normalizeWorktreeFilterState({ status: 'failed', query: 'q', sort: bad })).toEqual({
        status: 'failed',
        query: 'q',
        sort: 'recent'
      });
    }
  });

  it('normalizeWorktreeFilterState 非法 status 回退 all，非字符串 query 回退空串', () => {
    expect(normalizeWorktreeFilterState({ status: 'pending', query: 'x' })).toEqual({
      status: 'all',
      query: 'x',
      sort: 'recent'
    });
    expect(normalizeWorktreeFilterState({ status: 123, query: 'x' })).toEqual({
      status: 'all',
      query: 'x',
      sort: 'recent'
    });
    expect(normalizeWorktreeFilterState({ status: null, query: 'x' })).toEqual({
      status: 'all',
      query: 'x',
      sort: 'recent'
    });
    expect(normalizeWorktreeFilterState({ status: 'review', query: 42 })).toEqual({
      status: 'review',
      query: '',
      sort: 'recent'
    });
    expect(normalizeWorktreeFilterState({ status: 'review', query: null })).toEqual({
      status: 'review',
      query: '',
      sort: 'recent'
    });
    expect(normalizeWorktreeFilterState({ status: 'review' })).toEqual({
      status: 'review',
      query: '',
      sort: 'recent'
    });
    expect(normalizeWorktreeFilterState({ query: 'only-query' })).toEqual({
      status: 'all',
      query: 'only-query',
      sort: 'recent'
    });
  });

  it('normalizeWorktreeFilterState 超长 query 截断到上限', () => {
    const long = 'a'.repeat(WORKTREE_FILTER_QUERY_MAX + 50);
    const normalized = normalizeWorktreeFilterState({ status: 'working', query: long });
    expect(normalized.query).toHaveLength(WORKTREE_FILTER_QUERY_MAX);
    expect(normalized.query).toBe('a'.repeat(WORKTREE_FILTER_QUERY_MAX));
    // 截断前先 trim
    const padded = `   ${'b'.repeat(WORKTREE_FILTER_QUERY_MAX + 10)}   `;
    expect(normalizeWorktreeFilterState({ status: 'all', query: padded }).query).toBe(
      'b'.repeat(WORKTREE_FILTER_QUERY_MAX)
    );
    expect(WORKTREE_FILTER_QUERY_MAX).toBe(200);
  });

  it('normalizeWorktreeFilterState 非对象一律回退默认', () => {
    for (const raw of [null, undefined, [], ['review'], 'review', 42, true]) {
      expect(normalizeWorktreeFilterState(raw)).toEqual({
        status: 'all',
        query: '',
        sort: 'recent'
      });
    }
  });

  it('loadWorktreeFilterState 无数据或非法 JSON 返回默认', () => {
    const empty = memoryStorage();
    expect(loadWorktreeFilterState(empty as unknown as Storage)).toEqual({
      status: 'all',
      query: '',
      sort: 'recent'
    });
    const broken = memoryStorage({ [WORKTREE_FILTER_STORAGE_KEY]: '{not json' });
    expect(loadWorktreeFilterState(broken as unknown as Storage)).toEqual({
      status: 'all',
      query: '',
      sort: 'recent'
    });
    const nullJson = memoryStorage({ [WORKTREE_FILTER_STORAGE_KEY]: 'null' });
    expect(loadWorktreeFilterState(nullJson as unknown as Storage)).toEqual({
      status: 'all',
      query: '',
      sort: 'recent'
    });
  });

  it('loadWorktreeFilterState 合法回读并归一化，兼容旧存储', () => {
    const stored = memoryStorage({
      [WORKTREE_FILTER_STORAGE_KEY]: JSON.stringify({ status: 'review', query: ' feat ' })
    });
    expect(loadWorktreeFilterState(stored as unknown as Storage)).toEqual({
      status: 'review',
      query: 'feat',
      sort: 'recent'
    });
    const withSort = memoryStorage({
      [WORKTREE_FILTER_STORAGE_KEY]: JSON.stringify({
        status: 'review',
        query: 'feat',
        sort: 'title'
      })
    });
    expect(loadWorktreeFilterState(withSort as unknown as Storage)).toEqual({
      status: 'review',
      query: 'feat',
      sort: 'title'
    });
    const invalidStatus = memoryStorage({
      [WORKTREE_FILTER_STORAGE_KEY]: JSON.stringify({ status: 'bogus', query: 'x', sort: 'status' })
    });
    expect(loadWorktreeFilterState(invalidStatus as unknown as Storage)).toEqual({
      status: 'all',
      query: 'x',
      sort: 'status'
    });
    const invalidSort = memoryStorage({
      [WORKTREE_FILTER_STORAGE_KEY]: JSON.stringify({ status: 'review', query: 'x', sort: 'weird' })
    });
    expect(loadWorktreeFilterState(invalidSort as unknown as Storage)).toEqual({
      status: 'review',
      query: 'x',
      sort: 'recent'
    });
  });

  it('loadWorktreeFilterState 在 getItem 抛错时回退默认', () => {
    const throwing = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => undefined
    };
    expect(loadWorktreeFilterState(throwing as unknown as Storage)).toEqual({
      status: 'all',
      query: '',
      sort: 'recent'
    });
  });

  it('saveWorktreeFilterState 写入归一化后的 JSON（含 sort）', () => {
    const storage = memoryStorage();
    saveWorktreeFilterState(
      { status: 'failed', query: '  abc  ', sort: 'status' },
      storage as unknown as Storage
    );
    const raw = storage.getItem(WORKTREE_FILTER_STORAGE_KEY);
    expect(raw).toBe(JSON.stringify({ status: 'failed', query: 'abc', sort: 'status' }));

    saveWorktreeFilterState(
      {
        status: 'bogus' as WorktreeStatusFilter,
        query: 'x'.repeat(WORKTREE_FILTER_QUERY_MAX + 5),
        sort: 'bogus' as WorktreeSortMode
      },
      storage as unknown as Storage
    );
    const parsed = JSON.parse(storage.getItem(WORKTREE_FILTER_STORAGE_KEY) as string);
    expect(parsed).toEqual({
      status: 'all',
      query: 'x'.repeat(WORKTREE_FILTER_QUERY_MAX),
      sort: 'recent'
    });
  });

  it('saveWorktreeFilterState 在 setItem 抛错时静默忽略', () => {
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded');
      }
    };
    expect(() =>
      saveWorktreeFilterState(
        { status: 'done', query: 'q', sort: 'title' },
        throwing as unknown as Storage
      )
    ).not.toThrow();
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
