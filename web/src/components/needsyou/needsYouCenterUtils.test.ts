import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionLabel,
  countNeedsYouKinds,
  deepLinkLabel,
  filterNeedsYouItems,
  groupNeedsYouItems,
  isSeen,
  kindBadge,
  kindLabel,
  kindTone,
  loadNeedsYouKindFilter,
  NEEDS_YOU_FILTER_STORAGE_KEY,
  NEEDS_YOU_KIND_FILTERS,
  normalizeNeedsYouItem,
  normalizeNeedsYouKindFilter,
  normalizeNeedsYouResponse,
  riskLabel,
  saveNeedsYouKindFilter,
  unseenCount,
  type NeedsYouItem,
  type NeedsYouKind,
  type NeedsYouKindFilter
} from './needsYouCenterUtils';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) ?? null) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    }
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
});

afterEach(() => {
  if (typeof window !== 'undefined' && window.localStorage) window.localStorage.clear();
  vi.unstubAllGlobals();
});

function makeItem(overrides: Partial<NeedsYouItem> = {}): NeedsYouItem {
  return {
    id: 'needs-1',
    kind: 'permission',
    source: 'main_session',
    title: '主会话审批',
    createdAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  };
}

describe('normalizeNeedsYouItem', () => {
  it('normalizes a full valid item and trims strings', () => {
    const result = normalizeNeedsYouItem({
      id: ' perm-1 ',
      kind: 'permission',
      source: 'main_session',
      workspaceId: ' ws-1 ',
      title: ' 允许 Bash? ',
      detail: ' 执行 ls ',
      createdAt: ' 2026-12-20T10:00:00.000Z ',
      actions: [
        { id: ' open ', label: ' 去批准 ' },
        { id: 'open', label: '重复 id' },
        { id: '', label: '缺 id' },
        { id: 'bad', label: '' },
        'bad'
      ],
      risk: ' high ',
      options: [' 允许 ', '拒绝', '允许', '', 42],
      deepLink: { view: 'main', sessionId: 's-1', requestId: ' r-1 ', extra: 5 }
    });

    expect(result).toEqual({
      id: 'perm-1',
      kind: 'permission',
      source: 'main_session',
      workspaceId: 'ws-1',
      title: '允许 Bash?',
      detail: '执行 ls',
      createdAt: '2026-12-20T10:00:00.000Z',
      actions: [{ id: 'open', label: '去批准' }],
      risk: 'high',
      options: ['允许', '拒绝'],
      deepLink: { view: 'main', sessionId: 's-1', requestId: 'r-1' }
    });
  });

  it('rejects non-objects, missing required fields, and unknown kinds', () => {
    expect(normalizeNeedsYouItem(null)).toBeNull();
    expect(normalizeNeedsYouItem('bad')).toBeNull();
    expect(normalizeNeedsYouItem([])).toBeNull();
    expect(
      normalizeNeedsYouItem({ kind: 'gate', source: 'orchestration', title: '缺 id' })
    ).toBeNull();
    expect(
      normalizeNeedsYouItem({ id: '   ', kind: 'gate', source: 'orchestration', title: '空 id' })
    ).toBeNull();
    expect(normalizeNeedsYouItem({ id: 'x', kind: 'gate', source: 'orchestration' })).toBeNull();
    expect(
      normalizeNeedsYouItem({ id: 'x', kind: 'gate', source: 'orchestration', title: '  ' })
    ).toBeNull();
    expect(
      normalizeNeedsYouItem({ id: 'x', kind: 'unknown_kind', source: 'orchestration', title: 't' })
    ).toBeNull();
    expect(normalizeNeedsYouItem({ id: 'x', source: 'orchestration', title: 't' })).toBeNull();
  });

  it('omits optional fields when absent or invalid and derives a fallback source', () => {
    expect(
      normalizeNeedsYouItem({
        id: 'gate-1',
        kind: 'gate',
        title: 'Worker 提问',
        detail: '   ',
        actions: 'bad',
        options: [],
        deepLink: { view: 'unknown', sessionId: 's-1' },
        risk: ''
      })
    ).toEqual({
      id: 'gate-1',
      kind: 'gate',
      source: 'orchestration',
      title: 'Worker 提问'
    });

    expect(
      normalizeNeedsYouItem({
        id: 'wf-1',
        kind: 'workflow_ask',
        title: '工作流提问',
        deepLink: { view: 'workflows', workflowRunId: 'wr-1', stepId: 'ask' }
      })
    ).toEqual({
      id: 'wf-1',
      kind: 'workflow_ask',
      source: 'workflows',
      title: '工作流提问',
      deepLink: { view: 'workflows', workflowRunId: 'wr-1', stepId: 'ask' }
    });

    expect(
      normalizeNeedsYouItem({
        id: 'perm-1',
        kind: 'permission',
        source: 'unknown_source',
        title: '审批'
      })?.source
    ).toBe('main_session');
  });

  it('accepts external result items with external deep links', () => {
    expect(
      normalizeNeedsYouItem({
        id: 'external_result:task-1',
        kind: 'external_result',
        source: 'external_agents',
        title: '外部 Agent 完成：写一首秋天的诗',
        detail: 'EXTERNAL_AGENT_DONE',
        actions: [{ id: 'view', label: '查看结果' }],
        deepLink: { view: 'external', agentId: 'agent-1', taskId: 'task-1' }
      })
    ).toEqual({
      id: 'external_result:task-1',
      kind: 'external_result',
      source: 'external_agents',
      title: '外部 Agent 完成：写一首秋天的诗',
      detail: 'EXTERNAL_AGENT_DONE',
      actions: [{ id: 'view', label: '查看结果' }],
      deepLink: { view: 'external', agentId: 'agent-1', taskId: 'task-1' }
    });

    expect(
      normalizeNeedsYouItem({
        id: 'external_result:task-2',
        kind: 'external_result',
        title: '外部 Agent 完成：默认来源'
      })
    ).toEqual({
      id: 'external_result:task-2',
      kind: 'external_result',
      source: 'external_agents',
      title: '外部 Agent 完成：默认来源'
    });
  });
});

describe('rework_exhausted normalization', () => {
  it('accepts rework source and delivery deep links', () => {
    expect(
      normalizeNeedsYouItem({
        id: 'rework:chain-1',
        kind: 'rework_exhausted',
        source: 'rework',
        title: '返工升级：修复登录回跳',
        detail: '已自动返工 3/3 次 · 原因：返工次数达上限',
        actions: [{ id: 'view', label: '查看交付卡' }],
        risk: 'medium',
        deepLink: { view: 'worktrees', codeRunId: 'cr-9', open: 'delivery' }
      })
    ).toEqual({
      id: 'rework:chain-1',
      kind: 'rework_exhausted',
      source: 'rework',
      title: '返工升级：修复登录回跳',
      detail: '已自动返工 3/3 次 · 原因：返工次数达上限',
      actions: [{ id: 'view', label: '查看交付卡' }],
      risk: 'medium',
      deepLink: { view: 'worktrees', codeRunId: 'cr-9', open: 'delivery' }
    });

    expect(
      normalizeNeedsYouItem({
        id: 'rework:chain-2',
        kind: 'rework_exhausted',
        title: '返工升级'
      })?.source
    ).toBe('rework');
  });
});

describe('kind helpers', () => {
  it('maps every kind to its label, badge, and tone', () => {
    expect(kindLabel('permission')).toBe('主会话审批');
    expect(kindLabel('gate')).toBe('Worker 提问');
    expect(kindLabel('dispatch_waiting')).toBe('Worker 等待');
    expect(kindLabel('dispatch_failed')).toBe('Worker 失败');
    expect(kindLabel('workflow_ask')).toBe('工作流提问');
    expect(kindLabel('external_result')).toBe('外部结果');
    expect(kindLabel('rework_exhausted')).toBe('返工升级');

    expect(kindBadge('permission')).toBe('审批');
    expect(kindBadge('gate')).toBe('提问');
    expect(kindBadge('dispatch_waiting')).toBe('等待');
    expect(kindBadge('dispatch_failed')).toBe('失败');
    expect(kindBadge('workflow_ask')).toBe('工作流');
    expect(kindBadge('external_result')).toBe('外部');
    expect(kindBadge('rework_exhausted')).toBe('返工');

    expect(kindTone('permission')).toBe('accent');
    expect(kindTone('gate')).toBe('warn');
    expect(kindTone('dispatch_waiting')).toBe('neutral');
    expect(kindTone('dispatch_failed')).toBe('danger');
    expect(kindTone('workflow_ask')).toBe('success');
    expect(kindTone('external_result')).toBe('accent');
    expect(kindTone('rework_exhausted')).toBe('danger');
  });

  it('falls back safely for unknown runtime kinds', () => {
    const unknown = 'mystery' as NeedsYouKind;
    expect(kindLabel(unknown)).toBe('待处理');
    expect(kindBadge(unknown)).toBe('待处理');
    expect(kindTone(unknown)).toBe('neutral');
  });
});

describe('groupNeedsYouItems', () => {
  it('orders groups by fixed kind order and omits empty groups', () => {
    const items = [
      makeItem({ id: 'wf-1', kind: 'workflow_ask', source: 'workflows', title: '工作流' }),
      makeItem({ id: 'fail-1', kind: 'dispatch_failed', source: 'orchestration', title: '失败' }),
      makeItem({ id: 'gate-1', kind: 'gate', source: 'orchestration', title: '提问' }),
      makeItem({ id: 'perm-1', kind: 'permission', source: 'main_session', title: '审批' })
    ];

    const groups = groupNeedsYouItems(items);
    expect(groups.map((group) => group.kind)).toEqual([
      'permission',
      'gate',
      'dispatch_failed',
      'workflow_ask'
    ]);
    expect(groups.map((group) => group.label)).toEqual([
      '主会话审批',
      'Worker 提问',
      'Worker 失败',
      '工作流提问'
    ]);
    expect(groups[0].items.map((item) => item.id)).toEqual(['perm-1']);
    expect(groupNeedsYouItems([])).toEqual([]);
  });

  it('places the external agents result group last with its label', () => {
    const items = [
      makeItem({
        id: 'external_result:task-1',
        kind: 'external_result',
        source: 'external_agents',
        title: '外部 Agent 完成：写一首秋天的诗'
      }),
      makeItem({ id: 'perm-1', kind: 'permission', source: 'main_session', title: '审批' })
    ];

    const groups = groupNeedsYouItems(items);
    expect(groups.map((group) => group.kind)).toEqual(['permission', 'external_result']);
    expect(groups.map((group) => group.label)).toEqual(['主会话审批', '外部 Agent 结果']);
    expect(groups[1].items.map((item) => item.id)).toEqual(['external_result:task-1']);
  });

  it('places the rework escalation group last with its label', () => {
    const items = [
      makeItem({
        id: 'rework:chain-1',
        kind: 'rework_exhausted',
        source: 'rework',
        title: '返工升级：修复登录回跳'
      }),
      makeItem({
        id: 'external_result:task-1',
        kind: 'external_result',
        source: 'external_agents',
        title: '外部 Agent 完成'
      }),
      makeItem({ id: 'perm-1', kind: 'permission', source: 'main_session', title: '审批' })
    ];

    const groups = groupNeedsYouItems(items);
    expect(groups.map((group) => group.kind)).toEqual([
      'permission',
      'external_result',
      'rework_exhausted'
    ]);
    expect(groups[2].label).toBe('返工升级');
    expect(groups[2].items.map((item) => item.id)).toEqual(['rework:chain-1']);
  });

  it('sorts items inside a group by createdAt descending with invalid times last', () => {
    const items = [
      makeItem({ id: 'invalid-1', kind: 'gate', createdAt: 'not-a-date' }),
      makeItem({ id: 'early', kind: 'gate', createdAt: '2026-12-20T08:00:00.000Z' }),
      makeItem({ id: 'missing', kind: 'gate', createdAt: undefined }),
      makeItem({ id: 'late', kind: 'gate', createdAt: '2026-12-20T12:00:00.000Z' }),
      makeItem({ id: 'invalid-2', kind: 'gate', createdAt: '' })
    ];

    const [group] = groupNeedsYouItems(items);
    expect(group.items.map((item) => item.id)).toEqual([
      'late',
      'early',
      'invalid-1',
      'missing',
      'invalid-2'
    ]);
    expect(items.map((item) => item.id)).toContain('invalid-1');
  });
});

describe('kind filters', () => {
  const items = [
    makeItem({ id: 'perm-1', kind: 'permission' }),
    makeItem({ id: 'perm-2', kind: 'permission' }),
    makeItem({ id: 'gate-1', kind: 'gate' }),
    makeItem({ id: 'fail-1', kind: 'dispatch_failed' }),
    makeItem({ id: 'wait-1', kind: 'dispatch_waiting' }),
    makeItem({ id: 'wf-1', kind: 'workflow_ask' }),
    makeItem({ id: 'ext-1', kind: 'external_result' }),
    makeItem({ id: 'rework-1', kind: 'rework_exhausted' })
  ];

  it('defines eight filters in the fixed order with unique ids', () => {
    expect(NEEDS_YOU_KIND_FILTERS.map((filter) => filter.id)).toEqual([
      'all',
      'permission',
      'gate',
      'dispatch_failed',
      'dispatch_waiting',
      'workflow_ask',
      'external_result',
      'rework_exhausted'
    ]);
    expect(NEEDS_YOU_KIND_FILTERS.map((filter) => filter.label)).toEqual([
      '全部',
      '审批',
      'Gate',
      '失败',
      '等待',
      '工作流',
      '外部结果',
      '返工升级'
    ]);
    expect(new Set(NEEDS_YOU_KIND_FILTERS.map((filter) => filter.id)).size).toBe(
      NEEDS_YOU_KIND_FILTERS.length
    );
  });

  it('counts each kind and the total', () => {
    expect(countNeedsYouKinds(items)).toEqual({
      all: 8,
      permission: 2,
      gate: 1,
      dispatch_failed: 1,
      dispatch_waiting: 1,
      workflow_ask: 1,
      external_result: 1,
      rework_exhausted: 1
    });
    expect(countNeedsYouKinds([])).toEqual({
      all: 0,
      permission: 0,
      gate: 0,
      dispatch_failed: 0,
      dispatch_waiting: 0,
      workflow_ask: 0,
      external_result: 0,
      rework_exhausted: 0
    });
  });

  it('filters by kind and keeps all items for the all filter', () => {
    expect(filterNeedsYouItems(items, 'all').map((item) => item.id)).toEqual(
      items.map((item) => item.id)
    );
    expect(filterNeedsYouItems(items, 'permission').map((item) => item.id)).toEqual([
      'perm-1',
      'perm-2'
    ]);
    expect(filterNeedsYouItems(items, 'gate').map((item) => item.id)).toEqual(['gate-1']);
    expect(filterNeedsYouItems(items, 'dispatch_failed').map((item) => item.id)).toEqual([
      'fail-1'
    ]);
    expect(filterNeedsYouItems(items, 'dispatch_waiting').map((item) => item.id)).toEqual([
      'wait-1'
    ]);
    expect(filterNeedsYouItems(items, 'workflow_ask').map((item) => item.id)).toEqual(['wf-1']);
    expect(filterNeedsYouItems(items, 'external_result').map((item) => item.id)).toEqual(['ext-1']);
    expect(filterNeedsYouItems(items, 'rework_exhausted').map((item) => item.id)).toEqual([
      'rework-1'
    ]);
    expect(filterNeedsYouItems(items, 'external_result')).not.toBe(items);
    expect(filterNeedsYouItems([], 'permission')).toEqual([]);
    expect(filterNeedsYouItems([makeItem({ kind: 'gate' })], 'permission')).toEqual([]);
  });
});

describe('kind filter storage', () => {
  it('exposes the storage key', () => {
    expect(NEEDS_YOU_FILTER_STORAGE_KEY).toBe('agent-office.needsyou.kindFilter.v1');
  });

  it('normalizes valid filter ids and falls back to all for anything else', () => {
    const ids = NEEDS_YOU_KIND_FILTERS.map((filter) => filter.id);
    expect(ids).toHaveLength(8);
    for (const id of ids) {
      expect(normalizeNeedsYouKindFilter(id)).toBe(id);
    }
    for (const value of ['', 'bogus', 'ALL', ' gate', 0, 1, null, undefined, {}, [], true]) {
      expect(normalizeNeedsYouKindFilter(value)).toBe('all');
    }
  });

  it('loads stored JSON strings, bare strings, and falls back for missing or invalid data', () => {
    expect(loadNeedsYouKindFilter()).toBe('all');

    window.localStorage.setItem(NEEDS_YOU_FILTER_STORAGE_KEY, JSON.stringify('permission'));
    expect(loadNeedsYouKindFilter()).toBe('permission');

    window.localStorage.setItem(NEEDS_YOU_FILTER_STORAGE_KEY, 'gate');
    expect(loadNeedsYouKindFilter()).toBe('gate');

    window.localStorage.setItem(NEEDS_YOU_FILTER_STORAGE_KEY, '{not json');
    expect(loadNeedsYouKindFilter()).toBe('all');

    window.localStorage.setItem(NEEDS_YOU_FILTER_STORAGE_KEY, JSON.stringify('bogus'));
    expect(loadNeedsYouKindFilter()).toBe('all');
  });

  it('reads through an explicit storage and swallows getItem errors', () => {
    const getItem = vi.fn((_key: string) => JSON.stringify('workflow_ask'));
    expect(loadNeedsYouKindFilter({ getItem })).toBe('workflow_ask');
    expect(getItem).toHaveBeenCalledWith(NEEDS_YOU_FILTER_STORAGE_KEY);

    expect(loadNeedsYouKindFilter({ getItem: () => null })).toBe('all');
    expect(
      loadNeedsYouKindFilter({
        getItem: () => {
          throw new Error('storage blocked');
        }
      })
    ).toBe('all');
    expect(loadNeedsYouKindFilter(null)).toBe('all');
  });

  it('saves a JSON-normalized filter and ignores setItem errors', () => {
    const setItem = vi.fn();
    saveNeedsYouKindFilter('gate', { setItem });
    expect(setItem).toHaveBeenCalledWith(NEEDS_YOU_FILTER_STORAGE_KEY, JSON.stringify('gate'));

    setItem.mockClear();
    saveNeedsYouKindFilter('bogus' as NeedsYouKindFilter, { setItem });
    expect(setItem).toHaveBeenCalledWith(NEEDS_YOU_FILTER_STORAGE_KEY, JSON.stringify('all'));

    expect(() =>
      saveNeedsYouKindFilter('permission', {
        setItem: () => {
          throw new Error('quota exceeded');
        }
      })
    ).not.toThrow();
    expect(() => saveNeedsYouKindFilter('permission', null)).not.toThrow();
  });

  it('writes and reads back through window.localStorage by default', () => {
    saveNeedsYouKindFilter('rework_exhausted');
    expect(window.localStorage.getItem(NEEDS_YOU_FILTER_STORAGE_KEY)).toBe(
      JSON.stringify('rework_exhausted')
    );
    expect(loadNeedsYouKindFilter()).toBe('rework_exhausted');

    saveNeedsYouKindFilter('bogus' as NeedsYouKindFilter);
    expect(window.localStorage.getItem(NEEDS_YOU_FILTER_STORAGE_KEY)).toBe(JSON.stringify('all'));
  });
});

describe('riskLabel', () => {
  it('maps known risk levels case-insensitively and ignores unknown values', () => {
    expect(riskLabel('low')).toBe('低风险');
    expect(riskLabel('MEDIUM')).toBe('中风险');
    expect(riskLabel(' high ')).toBe('高风险');
    expect(riskLabel('critical')).toBe('');
    expect(riskLabel('')).toBe('');
    expect(riskLabel()).toBe('');
  });
});

describe('deepLinkLabel and actionLabel', () => {
  it('returns labels for each deep link view with a fallback', () => {
    expect(deepLinkLabel(makeItem({ deepLink: { view: 'main', sessionId: 's-1' } }))).toBe(
      '打开主会话'
    );
    expect(deepLinkLabel(makeItem({ deepLink: { view: 'worktrees', runId: 'r-1' } }))).toBe(
      '查看 Worker'
    );
    expect(
      deepLinkLabel(
        makeItem({
          deepLink: { view: 'worktrees', codeRunId: 'cr-9', open: 'delivery' }
        })
      )
    ).toBe('查看交付卡');
    expect(
      deepLinkLabel(makeItem({ deepLink: { view: 'workflows', workflowRunId: 'wr-1' } }))
    ).toBe('去工作流');
    expect(
      deepLinkLabel(
        makeItem({ deepLink: { view: 'external', agentId: 'agent-1', taskId: 'task-1' } })
      )
    ).toBe('查看结果');
    expect(deepLinkLabel(makeItem())).toBe('去处理');
    expect(deepLinkLabel(makeItem({ deepLink: { view: 'other' as 'main' } }))).toBe('去处理');
  });

  it('returns 查看结果 for external deep links and view actions', () => {
    expect(
      actionLabel(
        makeItem({
          actions: [{ id: 'view', label: '立即查看' }],
          deepLink: { view: 'external', agentId: 'agent-1', taskId: 'task-1' }
        })
      )
    ).toBe('查看结果');
    expect(
      actionLabel(
        makeItem({
          deepLink: { view: 'external', agentId: 'agent-1', taskId: 'task-1' }
        })
      )
    ).toBe('查看结果');
  });

  it('prefers the first action label and falls back to the deep link label', () => {
    expect(
      actionLabel(
        makeItem({
          actions: [
            { id: 'a1', label: ' 立即批准 ' },
            { id: 'a2', label: '打开' }
          ],
          deepLink: { view: 'main', sessionId: 's-1' }
        })
      )
    ).toBe('立即批准');
    expect(
      actionLabel(
        makeItem({
          actions: [{ id: 'a1', label: '  ' }],
          deepLink: { view: 'worktrees', runId: 'r-1' }
        })
      )
    ).toBe('查看 Worker');
    expect(actionLabel(makeItem({ actions: [] }))).toBe('去处理');
  });
});

describe('isSeen and unseenCount', () => {
  const items = [makeItem({ id: 'a' }), makeItem({ id: 'b' }), makeItem({ id: 'c' })];

  it('checks whether an item id is in seenIds', () => {
    expect(isSeen(items[0], ['a'])).toBe(true);
    expect(isSeen(items[1], ['a'])).toBe(false);
    expect(isSeen(items[1], undefined)).toBe(false);
    expect(isSeen(items[1], [])).toBe(false);
  });

  it('counts unseen items', () => {
    expect(unseenCount(items, [])).toBe(3);
    expect(unseenCount(items, undefined)).toBe(3);
    expect(unseenCount(items, ['a', 'c'])).toBe(1);
    expect(unseenCount(items, ['a', 'b', 'c'])).toBe(0);
    expect(unseenCount([], ['a'])).toBe(0);
  });
});

describe('normalizeNeedsYouResponse', () => {
  it('normalizes items, counts, ok flag, and generatedAt', () => {
    const response = normalizeNeedsYouResponse({
      ok: true,
      generatedAt: ' 2026-12-20T12:00:00.000Z ',
      items: [
        {
          id: 'perm-1',
          kind: 'permission',
          source: 'main_session',
          title: '审批'
        },
        {
          id: 'gate-1',
          kind: 'gate',
          source: 'orchestration',
          title: '提问'
        },
        null,
        { id: 'bad', kind: 'nope', source: 'main_session', title: '无效' }
      ],
      counts: { total: 2, byKind: { permission: 1, gate: 1, unknown: 5 } }
    });

    expect(response.ok).toBe(true);
    expect(response.generatedAt).toBe('2026-12-20T12:00:00.000Z');
    expect(response.items.map((item) => item.id)).toEqual(['perm-1', 'gate-1']);
    expect(response.counts).toEqual({ total: 2, byKind: { permission: 1, gate: 1 } });
  });

  it('falls back to counts derived from items when counts are missing', () => {
    const response = normalizeNeedsYouResponse({
      items: [
        { id: 'a', kind: 'permission', source: 'main_session', title: 'A' },
        { id: 'b', kind: 'permission', source: 'main_session', title: 'B' },
        { id: 'c', kind: 'workflow_ask', source: 'workflows', title: 'C' }
      ]
    });

    expect(response.items).toHaveLength(3);
    expect(response.counts).toEqual({
      total: 3,
      byKind: { permission: 2, workflow_ask: 1 }
    });
    expect(response.ok).toBeUndefined();
    expect(response.generatedAt).toBeUndefined();
  });

  it('derives total from byKind when total is invalid', () => {
    const response = normalizeNeedsYouResponse({
      items: [],
      counts: { total: -1, byKind: { gate: 3, dispatch_failed: 2 } }
    });

    expect(response.counts).toEqual({ total: 5, byKind: { gate: 3, dispatch_failed: 2 } });
  });

  it('returns empty items and counts for invalid payloads', () => {
    expect(normalizeNeedsYouResponse(null)).toEqual({
      items: [],
      counts: { total: 0, byKind: {} }
    });
    expect(normalizeNeedsYouResponse('bad')).toEqual({
      items: [],
      counts: { total: 0, byKind: {} }
    });
    expect(normalizeNeedsYouResponse({ items: 'bad', counts: 'bad' })).toEqual({
      items: [],
      counts: { total: 0, byKind: {} }
    });
  });
});
