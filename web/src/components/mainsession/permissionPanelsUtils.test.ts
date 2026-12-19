import { describe, expect, it } from 'vitest';
import {
  filterAuditEntries,
  formatPermissionTime,
  groupRulesByScope,
  normalizeAuditEntries,
  normalizePermissionRules,
  permissionActionLabel,
  permissionDecisionLabel,
  permissionEventLabel,
  permissionRiskLabel,
  permissionScopeLabel,
  type PermissionAuditEntry,
  type PermissionRule
} from './permissionPanelsUtils';

function makeRule(overrides: Partial<PermissionRule> = {}): PermissionRule {
  return {
    id: 'rule-1',
    scope: 'session',
    action: 'allow',
    toolKey: 'Bash',
    resourceKey: 'cmd:ls',
    resourceLabel: '列出文件',
    risk: 'low',
    createdAt: '2026-12-19T09:00:00',
    version: 1,
    ...overrides
  };
}

function makeAudit(overrides: Partial<PermissionAuditEntry> = {}): PermissionAuditEntry {
  return {
    seq: 1,
    ts: '2026-12-19T09:00:00',
    auditId: 'audit-1',
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    event: 'requested',
    toolKey: 'Bash',
    risk: 'low',
    resourcePreview: 'ls -la',
    prevHash: '',
    hash: 'hash-1',
    ...overrides
  };
}

describe('normalizePermissionRules', () => {
  it('从响应或数组归一化规则，填充可读回退并丢弃无效/重复项', () => {
    const result = normalizePermissionRules({
      ok: true,
      rules: [
        {
          id: ' rule-session ',
          scope: 'session',
          action: 'allow',
          toolKey: ' Bash ',
          resourceKey: ' cmd:ls ',
          resourceLabel: ' ls -la ',
          risk: 'low',
          createdAt: '2026-12-19T09:00:00',
          version: 2,
          sessionId: 'sess-1'
        },
        {
          id: 'rule-project',
          scope: 'project',
          action: 'deny',
          toolKey: 'Edit',
          resourceKey: 'src/config.ts',
          resourcePreview: 'src/config.ts 摘要',
          risk: 'high',
          createdAt: '2026-12-19T10:00:00',
          version: '3',
          workspaceId: 'ws-1',
          expiresAt: '2027-01-01T00:00:00'
        },
        {
          id: 'rule-project',
          scope: 'project',
          action: 'allow',
          toolKey: 'Edit',
          resourceLabel: '重复项应忽略',
          risk: 'low'
        },
        {
          id: 'rule-once',
          scope: 'once',
          action: 'allow',
          toolKey: 'Read',
          resourceLabel: '不能持久化'
        },
        {
          scope: 'user',
          action: 'allow',
          toolKey: 'Read'
        }
      ]
    });

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      id: 'rule-session',
      scope: 'session',
      action: 'allow',
      toolKey: 'Bash',
      resourceKey: 'cmd:ls',
      resourceLabel: 'ls -la',
      risk: 'low',
      createdAt: '2026-12-19T09:00:00',
      version: 2,
      sessionId: 'sess-1'
    });
    expect(result[1]).toMatchObject({
      id: 'rule-project',
      scope: 'project',
      action: 'deny',
      toolKey: 'Edit',
      resourceLabel: 'src/config.ts 摘要',
      risk: 'high',
      version: 3,
      workspaceId: 'ws-1',
      expiresAt: '2027-01-01T00:00:00'
    });
    expect(result[1].resourceLabel).not.toContain('重复项');
  });

  it('兼容直接数组、缺失资源摘要和空输入', () => {
    const result = normalizePermissionRules([
      {
        id: 'rule-read',
        scope: 'user',
        action: 'allow',
        toolKey: 'Read',
        risk: 'unexpected'
      }
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      resourceKey: '',
      resourceLabel: '未提供资源摘要',
      risk: '',
      createdAt: '',
      version: 0
    });
    expect(normalizePermissionRules(null)).toEqual([]);
    expect(normalizePermissionRules({ ok: true, rules: [] })).toEqual([]);
  });
});

describe('normalizeAuditEntries', () => {
  it('按时间倒序归一化审计条目、保留哈希字段并去重', () => {
    const result = normalizeAuditEntries({
      ok: true,
      entries: [
        {
          seq: 1,
          ts: '2026-12-19T09:00:00',
          auditId: 'audit-old',
          sessionId: 'sess-1',
          workspaceId: 'ws-1',
          event: 'requested',
          toolKey: 'Bash',
          risk: 'low',
          resourcePreview: 'ls -la',
          prevHash: '',
          hash: 'hash-1'
        },
        {
          seq: 2,
          ts: '2026-12-19T10:00:00',
          auditId: 'audit-new',
          sessionId: 'sess-1',
          workspaceId: 'ws-1',
          event: 'resolved',
          decision: 'ALLOW',
          scope: 'session',
          requestId: 'req-2',
          toolKey: 'Read',
          risk: 'medium',
          resourceHash: 'sha256:abc',
          prevHash: 'hash-1',
          hash: 'hash-2'
        },
        {
          seq: 2,
          ts: '2026-12-19T10:00:00',
          auditId: 'audit-new',
          event: 'resolved',
          decision: 'deny'
        },
        null
      ]
    });

    expect(result.map((entry) => entry.auditId)).toEqual(['audit-new', 'audit-old']);
    expect(result[0]).toMatchObject({
      seq: 2,
      event: 'resolved',
      decision: 'allow',
      scope: 'session',
      requestId: 'req-2',
      risk: 'medium',
      resourceHash: 'sha256:abc',
      prevHash: 'hash-1',
      hash: 'hash-2'
    });
    expect(result[1].decision).toBeUndefined();
    expect(result[1].prevHash).toBe('');
    expect(result[1].hash).toBe('hash-1');
  });

  it('兼容直接数组、无 auditId 回退和空输入', () => {
    const result = normalizeAuditEntries([
      {
        seq: 7,
        event: 'rule_created',
        prevHash: 'p',
        hash: 'h'
      }
    ]);
    expect(result[0].auditId).toBe('seq-7');
    expect(result[0].event).toBe('rule_created');
    expect(normalizeAuditEntries({ entries: [] })).toEqual([]);
    expect(normalizeAuditEntries(null)).toEqual([]);
  });
});

describe('权限标签与时间格式化', () => {
  it('映射事件、决定、作用域、风险与操作', () => {
    expect(permissionEventLabel('requested')).toBe('请求');
    expect(permissionEventLabel('resolved')).toBe('决定');
    expect(permissionEventLabel('rule_created')).toBe('规则创建');
    expect(permissionEventLabel('rule_revoked')).toBe('规则撤销');
    expect(permissionEventLabel('stale')).toBe('已过期');
    expect(permissionEventLabel('runtime_changed')).toBe('运行时变更');
    expect(permissionEventLabel('custom_event')).toBe('custom_event');

    expect(permissionDecisionLabel('allow')).toBe('允许');
    expect(permissionDecisionLabel('deny')).toBe('拒绝');
    expect(permissionDecisionLabel('auto_allow')).toBe('自动放行');
    expect(permissionDecisionLabel('stale')).toBe('已过期');
    expect(permissionDecisionLabel('expired')).toBe('已过期');
    expect(permissionDecisionLabel(undefined)).toBe('未提供');

    expect(permissionScopeLabel('once')).toBe('仅本次');
    expect(permissionScopeLabel('session')).toBe('本会话');
    expect(permissionScopeLabel('project')).toBe('本项目');
    expect(permissionScopeLabel('user')).toBe('用户');

    expect(permissionRiskLabel('low')).toBe('低风险');
    expect(permissionRiskLabel('medium')).toBe('中风险');
    expect(permissionRiskLabel('high')).toBe('高风险');
    expect(permissionRiskLabel('')).toBe('未知风险');

    expect(permissionActionLabel('allow')).toBe('允许');
    expect(permissionActionLabel('deny')).toBe('拒绝');
  });

  it('格式化合法时间、保留原始非法值并处理空值', () => {
    expect(formatPermissionTime('2026-12-19T09:30:05')).toBe('2026-12-19 09:30:05');
    expect(formatPermissionTime('not-a-date')).toBe('not-a-date');
    expect(formatPermissionTime('')).toBe('时间未知');
  });
});

describe('groupRulesByScope', () => {
  it('固定按本会话、本项目、用户分组并在组内保持原顺序', () => {
    const groups = groupRulesByScope([
      makeRule({ id: 'user-1', scope: 'user' }),
      makeRule({ id: 'session-1', scope: 'session' }),
      makeRule({ id: 'project-1', scope: 'project' }),
      makeRule({ id: 'session-2', scope: 'session' })
    ]);

    expect(groups.map((group) => [group.scope, group.label])).toEqual([
      ['session', '本会话'],
      ['project', '本项目'],
      ['user', '用户']
    ]);
    expect(groups[0].rules.map((rule) => rule.id)).toEqual(['session-1', 'session-2']);
    expect(groups[1].rules.map((rule) => rule.id)).toEqual(['project-1']);
    expect(groups[2].rules.map((rule) => rule.id)).toEqual(['user-1']);
  });

  it('只为非空作用域生成分组', () => {
    expect(groupRulesByScope([makeRule({ scope: 'project' })])).toHaveLength(1);
    expect(groupRulesByScope([])).toEqual([]);
  });
});

describe('filterAuditEntries', () => {
  const entries = [
    makeAudit({ auditId: 'allow', decision: 'allow', event: 'resolved' }),
    makeAudit({ auditId: 'deny', decision: 'deny', event: 'resolved' }),
    makeAudit({
      auditId: 'auto',
      decision: 'auto_allow',
      event: 'resolved',
      ruleId: 'rule-1'
    }),
    makeAudit({ auditId: 'created', event: 'rule_created', ruleId: 'rule-1' }),
    makeAudit({ auditId: 'revoked', event: 'rule_revoked', ruleId: 'rule-1' })
  ];

  it('支持全部、允许、拒绝、自动放行与规则事件', () => {
    expect(filterAuditEntries(entries, 'all').map((entry) => entry.auditId)).toEqual([
      'allow',
      'deny',
      'auto',
      'created',
      'revoked'
    ]);
    expect(filterAuditEntries(entries, 'allow').map((entry) => entry.auditId)).toEqual(['allow']);
    expect(filterAuditEntries(entries, 'deny').map((entry) => entry.auditId)).toEqual(['deny']);
    expect(filterAuditEntries(entries, 'auto_allow').map((entry) => entry.auditId)).toEqual([
      'auto'
    ]);
    expect(filterAuditEntries(entries, 'rules').map((entry) => entry.auditId)).toEqual([
      'created',
      'revoked'
    ]);
  });

  it('返回新数组且不修改输入', () => {
    const snapshot = entries.map((entry) => entry.auditId);
    const filtered = filterAuditEntries(entries, 'all');
    expect(filtered).not.toBe(entries);
    expect(filtered.map((entry) => entry.auditId)).toEqual(snapshot);
    expect(filterAuditEntries(entries, 'unknown-filter')).toHaveLength(entries.length);
  });
});
