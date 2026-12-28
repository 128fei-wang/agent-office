import { describe, expect, it } from 'vitest';
import {
  EMPTY_PERMISSION_SETTINGS,
  filterAuditEntries,
  formatPermissionDuration,
  formatPermissionTime,
  formatTrustCountdown,
  groupRulesByScope,
  mergePermissionSettings,
  normalizeAuditEntries,
  normalizePermissionForecast,
  normalizePermissionRules,
  permissionActionLabel,
  permissionDecisionLabel,
  permissionEventLabel,
  permissionForecastConfidenceLabel,
  permissionForecastSummary,
  permissionForecastToolLabel,
  permissionRiskLabel,
  permissionScopeLabel,
  permissionTrustReceiptText,
  permissionTrustTtlMinutes,
  trustRemainingSecondsFor,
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

describe('信任阶梯辅助函数', () => {
  it('格式化信任持续时长', () => {
    expect(formatPermissionDuration(0)).toBe('0 秒');
    expect(formatPermissionDuration(59)).toBe('59 秒');
    expect(formatPermissionDuration(60)).toBe('1 分钟');
    expect(formatPermissionDuration(720)).toBe('12 分钟');
    expect(formatPermissionDuration(3599)).toBe('59 分钟');
    expect(formatPermissionDuration(3600)).toBe('1 小时 0 分钟');
    expect(formatPermissionDuration(3720)).toBe('1 小时 2 分钟');
    expect(formatPermissionDuration(-5)).toBe('0 秒');
  });

  it('格式化倒计时 mm:ss', () => {
    expect(formatTrustCountdown(0)).toBe('00:00');
    expect(formatTrustCountdown(9)).toBe('00:09');
    expect(formatTrustCountdown(60)).toBe('01:00');
    expect(formatTrustCountdown(1800)).toBe('30:00');
    expect(formatTrustCountdown(3599)).toBe('59:59');
    expect(formatTrustCountdown(-3)).toBe('00:00');
  });

  it('按 trustUntil 与剩余秒数推导 TTL 档位', () => {
    const now = Date.parse('2026-12-28T10:00:00Z');
    expect(trustRemainingSecondsFor('2026-12-28T10:00:30Z', now)).toBe(30);
    expect(trustRemainingSecondsFor('2026-12-28T09:59:00Z', now)).toBe(0);
    expect(trustRemainingSecondsFor('not-a-date', now)).toBeNull();
    expect(trustRemainingSecondsFor(null, now)).toBeNull();

    expect(permissionTrustTtlMinutes(null, null, now)).toBe(0);
    expect(permissionTrustTtlMinutes('2026-12-28T10:00:30Z', 1800, now)).toBe(30);
    expect(permissionTrustTtlMinutes('2026-12-28T10:00:30Z', 1801, now)).toBe(60);
    expect(permissionTrustTtlMinutes('2026-12-28T10:00:00Z', 0, now)).toBe(0);
    expect(permissionTrustTtlMinutes('2026-12-28T10:30:00Z', null, now)).toBe(30);
    expect(permissionTrustTtlMinutes('2026-12-28T11:00:00Z', null, now)).toBe(60);
  });

  it('生成信任回执文案（完整、紧凑与到期前缀）', () => {
    const receipt = {
      startedAt: '2026-12-28T10:00:00Z',
      endedAt: '2026-12-28T10:12:00Z',
      durationSeconds: 720,
      predictedRequests: 3,
      predictedHighRisk: 1,
      actualAutoAllowed: 2,
      actualHighRisk: 1,
      byTool: [{ toolKey: 'Bash', count: 2, highRisk: 1 }],
      reason: 'user' as const
    };
    expect(permissionTrustReceiptText(receipt)).toBe(
      '上次信任回执：推演 3 次（高风险 1）· 实际自动放行 2 次（高风险 1）· 持续 12 分钟'
    );
    expect(permissionTrustReceiptText(receipt, { compact: true })).toBe(
      '上次信任回执：推演 3（高风险 1）· 实际放行 2（高风险 1）'
    );
    expect(permissionTrustReceiptText({ ...receipt, reason: 'expired' })).toBe(
      '信任到期自动收回 · 上次信任回执：推演 3 次（高风险 1）· 实际自动放行 2 次（高风险 1）· 持续 12 分钟'
    );
    expect(permissionTrustReceiptText(null)).toBe('');
  });

  it('生成推演摘要、置信度与工具分布文案', () => {
    const forecast = {
      windowDays: 7,
      scopeUsed: 'session' as const,
      sampleSize: 5,
      confidence: 'medium' as const,
      requests: 5,
      highRisk: 2,
      allowed: 4,
      denied: 1,
      autoAllowed: 1,
      autoAllowedHighRisk: 0,
      avgDecisionSeconds: 12.5,
      byTool: [{ toolKey: 'Bash', count: 3, highRisk: 2 }],
      predicted: {
        ifAutoAllowAll: { autoAllowed: 5, autoAllowedHighRisk: 2 },
        ifSafeOnly: { autoAllowed: 3, stillAsk: 2 }
      },
      generatedAt: '2026-12-28T10:00:00Z'
    };
    expect(permissionForecastSummary(forecast, true)).toBe(
      '按过去 7 天（本会话）5 次请求推演：开启后约自动放行 5 次，其中高风险 2 次；过去人工平均等待 12.5 秒。'
    );
    expect(permissionForecastSummary(forecast, false)).toBe(
      '按过去 7 天（本会话）5 次请求推演：仅低 / 中风险约自动放行 3 次，仍有 2 次高风险需你确认；过去人工平均等待 12.5 秒。'
    );
    expect(
      permissionForecastSummary({ ...forecast, sampleSize: 0, confidence: 'none' }, true)
    ).toBe('过去 7 天暂无权限请求记录，暂无可推演的样本。');
    expect(
      permissionForecastSummary({ ...forecast, scopeUsed: 'all', avgDecisionSeconds: null }, true)
    ).toBe('按过去 7 天（全部会话）5 次请求推演：开启后约自动放行 5 次，其中高风险 2 次。');

    expect(permissionForecastConfidenceLabel('none')).toBe('无样本');
    expect(permissionForecastConfidenceLabel('low')).toBe('低');
    expect(permissionForecastConfidenceLabel('medium')).toBe('中');
    expect(permissionForecastConfidenceLabel('high')).toBe('高');
    expect(permissionForecastConfidenceLabel('unknown')).toBe('无样本');
    expect(permissionForecastToolLabel({ toolKey: 'Bash', count: 3, highRisk: 2 })).toBe(
      'Bash ×3（高风险 2）'
    );
    expect(permissionForecastToolLabel({ count: 1 })).toBe('unknown ×1（高风险 0）');
  });

  it('归一化推演响应并容错缺失字段', () => {
    expect(normalizePermissionForecast(null)).toBeNull();
    const forecast = normalizePermissionForecast({
      windowDays: '7',
      scopeUsed: 'session',
      sampleSize: 5,
      confidence: 'MEDIUM',
      requests: 5,
      highRisk: 2,
      avgDecisionSeconds: 12.5,
      byTool: [{ toolKey: ' Bash ', count: '3', highRisk: 2 }],
      predicted: {
        ifAutoAllowAll: { autoAllowed: 5, autoAllowedHighRisk: 2 },
        ifSafeOnly: { autoAllowed: 3, stillAsk: 2 }
      }
    });
    expect(forecast).toMatchObject({
      windowDays: 7,
      scopeUsed: 'session',
      sampleSize: 5,
      confidence: 'medium',
      requests: 5,
      highRisk: 2,
      avgDecisionSeconds: 12.5,
      byTool: [{ toolKey: 'Bash', count: 3, highRisk: 2, allowed: 0, denied: 0, autoAllowed: 0 }],
      predicted: {
        ifAutoAllowAll: { autoAllowed: 5, autoAllowedHighRisk: 2 },
        ifSafeOnly: { autoAllowed: 3, stillAsk: 2 }
      }
    });
    expect(normalizePermissionForecast({})).toMatchObject({
      windowDays: 7,
      scopeUsed: 'all',
      sampleSize: 0,
      confidence: 'none',
      byTool: []
    });
  });

  it('合并设置视图，处理过期、关闭与回执', () => {
    const initial = mergePermissionSettings(
      {
        autoAllowAll: true,
        autoAllowHighRisk: false,
        trustUntil: '2026-12-28T10:30:00Z',
        trustRemainingSeconds: 1800,
        trustExpired: false,
        lastReceipt: null
      },
      { ...EMPTY_PERMISSION_SETTINGS },
      {}
    );
    expect(initial).toMatchObject({
      autoAllowAll: true,
      autoAllowHighRisk: false,
      trustUntil: '2026-12-28T10:30:00Z',
      trustRemainingSeconds: 1800,
      trustExpired: false,
      lastReceipt: null
    });

    const closed = mergePermissionSettings({ autoAllowAll: false }, initial, {
      autoAllowAll: false,
      trustExpired: false,
      trustUntil: null,
      receipt: {
        startedAt: '2026-12-28T10:00:00Z',
        endedAt: '2026-12-28T10:12:00Z',
        durationSeconds: 720,
        predictedRequests: 3,
        predictedHighRisk: 1,
        actualAutoAllowed: 2,
        actualHighRisk: 1,
        reason: 'user'
      }
    });
    expect(closed).toMatchObject({
      autoAllowAll: false,
      autoAllowHighRisk: false,
      trustUntil: null,
      trustRemainingSeconds: null,
      trustExpired: false
    });
    expect(closed.lastReceipt).toMatchObject({ actualAutoAllowed: 2, reason: 'user' });

    const expired = mergePermissionSettings(
      {
        autoAllowAll: false,
        trustExpired: true,
        trustUntil: null,
        trustRemainingSeconds: 0,
        lastReceipt: {
          startedAt: '2026-12-28T09:00:00Z',
          endedAt: '2026-12-28T09:30:00Z',
          durationSeconds: 1800,
          predictedRequests: 1,
          predictedHighRisk: 0,
          actualAutoAllowed: 1,
          actualHighRisk: 0,
          reason: 'expired'
        }
      },
      initial
    );
    expect(expired).toMatchObject({
      autoAllowAll: false,
      trustUntil: null,
      trustRemainingSeconds: 0,
      trustExpired: true
    });
    expect(expired.lastReceipt?.reason).toBe('expired');
  });
});
