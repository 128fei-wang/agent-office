import { describe, expect, it } from 'vitest';
import type { AgentSessionSummary } from '../../api/types';
import {
  filterSessions,
  groupSessionsByWorkspace,
  nextSelectedSessionId
} from './sessionListUtils';

type TestSession = AgentSessionSummary & { archivedAt?: string };

function makeSession(overrides: Partial<TestSession> = {}): TestSession {
  return {
    id: 'sess-1',
    workspaceId: 'ws-alpha',
    workspaceName: 'Alpha Workspace',
    title: '修复登录回跳',
    agentKind: 'codex',
    agentName: 'Codex CLI',
    permissionMode: 'auto-edits',
    status: 'idle',
    lastSeq: 0,
    createdAt: '2026-12-18T07:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides
  };
}

describe('filterSessions', () => {
  const sessions = [
    makeSession({ id: 'title', title: 'Fix LOGIN redirect', updatedAt: '2026-12-18T10:00:00Z' }),
    makeSession({
      id: 'workspace',
      title: '发票导出',
      workspaceId: 'ws-beta',
      workspaceName: 'Billing API',
      updatedAt: '2026-12-18T09:00:00Z'
    }),
    makeSession({
      id: 'agent',
      title: '整理任务',
      agentKind: 'claude',
      agentName: 'Claude Code',
      updatedAt: '2026-12-18T08:00:00Z'
    }),
    makeSession({
      id: 'archived',
      title: '旧登录实验',
      agentName: 'Codex CLI',
      archivedAt: '2026-12-18T07:30:00.000Z',
      updatedAt: '2026-12-18T07:00:00Z'
    })
  ];

  it('默认只返回未归档会话，并按标题、工作区名、Agent 名做大小写不敏感匹配', () => {
    expect(
      filterSessions(sessions, { query: '', showArchived: false }).map((item) => item.id)
    ).toEqual(['title', 'workspace', 'agent']);
    expect(
      filterSessions(sessions, { query: '  login  ', showArchived: false }).map((item) => item.id)
    ).toEqual(['title']);
    expect(
      filterSessions(sessions, { query: 'BILLING', showArchived: false }).map((item) => item.id)
    ).toEqual(['workspace']);
    expect(
      filterSessions(sessions, { query: 'claude', showArchived: false }).map((item) => item.id)
    ).toEqual(['agent']);
  });

  it('已归档视图只返回归档会话，并继续应用搜索', () => {
    expect(
      filterSessions(sessions, { query: '', showArchived: true }).map((item) => item.id)
    ).toEqual(['archived']);
    expect(
      filterSessions(sessions, { query: '旧登录', showArchived: true }).map((item) => item.id)
    ).toEqual(['archived']);
    expect(filterSessions(sessions, { query: '不存在的词', showArchived: true })).toEqual([]);
  });

  it('空白 query 不改变当前归档视图结果', () => {
    expect(filterSessions(sessions, { query: '   ', showArchived: false })).toHaveLength(3);
    expect(filterSessions(sessions, { query: '   ', showArchived: true })).toHaveLength(1);
  });
});

describe('groupSessionsByWorkspace', () => {
  it('按工作区聚合，组内按 updatedAt 倒序，且不修改原数组', () => {
    const sessions = [
      makeSession({
        id: 'alpha-old',
        workspaceId: 'ws-alpha',
        workspaceName: 'Alpha',
        updatedAt: '2026-12-18T07:00:00.000Z'
      }),
      makeSession({
        id: 'beta-new',
        workspaceId: 'ws-beta',
        workspaceName: 'Beta',
        updatedAt: '2026-12-18T11:00:00.000Z'
      }),
      makeSession({
        id: 'alpha-new',
        workspaceId: 'ws-alpha',
        workspaceName: 'Alpha',
        updatedAt: '2026-12-18T10:00:00.000Z'
      }),
      makeSession({
        id: 'alpha-invalid',
        workspaceId: 'ws-alpha',
        workspaceName: 'Alpha',
        updatedAt: 'not-a-date'
      })
    ];
    const originalOrder = sessions.map((session) => session.id);

    const groups = groupSessionsByWorkspace(sessions);

    expect(groups.map((group) => group.workspaceId)).toEqual(['ws-beta', 'ws-alpha']);
    expect(groups.map((group) => group.workspaceName)).toEqual(['Beta', 'Alpha']);
    expect(groups[1]?.sessions.map((session) => session.id)).toEqual([
      'alpha-new',
      'alpha-old',
      'alpha-invalid'
    ]);
    expect(sessions.map((session) => session.id)).toEqual(originalOrder);
  });

  it('同一当时间保持原顺序作为稳定排序，并兼容缺失工作区 ID', () => {
    const sessions = [
      makeSession({
        id: 'first',
        workspaceId: '',
        workspaceName: '无 ID 工作区',
        updatedAt: '2026-12-18T10:00:00.000Z'
      }),
      makeSession({
        id: 'second',
        workspaceId: '',
        workspaceName: '无 ID 工作区',
        updatedAt: '2026-12-18T10:00:00.000Z'
      })
    ];

    const groups = groupSessionsByWorkspace(sessions);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.sessions.map((session) => session.id)).toEqual(['first', 'second']);
    expect(groups[0]?.workspaceId).toBe('无 ID 工作区');
  });
});

describe('nextSelectedSessionId', () => {
  const sessions = [makeSession({ id: 'sess-1' }), makeSession({ id: 'sess-2' })];

  it('当前 ID 仍可见时优先保留', () => {
    expect(nextSelectedSessionId({ sessions, currentId: 'sess-2', urlId: 'sess-1' })).toBe(
      'sess-2'
    );
  });

  it('当前 ID 失效时回退到 URL 中合法会话', () => {
    expect(nextSelectedSessionId({ sessions, currentId: 'archived', urlId: 'sess-2' })).toBe(
      'sess-2'
    );
  });

  it('当前和 URL 都失效时回退首项，空列表返回空字符串', () => {
    expect(nextSelectedSessionId({ sessions, currentId: 'gone', urlId: 'also-gone' })).toBe(
      'sess-1'
    );
    expect(nextSelectedSessionId({ sessions: [], currentId: 'sess-1', urlId: 'sess-2' })).toBe('');
  });
});
