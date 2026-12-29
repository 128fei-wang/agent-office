import { describe, expect, it } from 'vitest';
import { formatTime } from '../../utils/format';
import type { RetentionHistoryEntry, RetentionPolicySettings } from '../../api/types';
import {
  buildRetentionOverrides,
  checkDisplayName,
  checkStatusLabel,
  countHealthSection,
  formatBytes,
  formatExtraHealthCounts,
  formatGeneratedAt,
  formatHealthCounts,
  formatHealthDetails,
  formatHistoryTime,
  hasHealthDetails,
  normalizeHealthReport,
  normalizeRetentionPolicySettings,
  overallLabel,
  overallStatus,
  resolveRetentionPolicyBounds,
  retentionPolicyFormFromSettings,
  sectionOverallStatus,
  sectionTitle,
  summarizeGovernanceHistory,
  summarizeGovernanceReport,
  summarizeHealthChecks
} from './healthUtils';

const report = {
  generatedAt: '2026-12-16T08:00:00Z',
  version: '1.82.0',
  overall: 'warn',
  data: {
    status: 'warn',
    summary: '数据验证有一项提醒',
    counts: { ok: 1, warn: 1, error: 0, skip: 0 },
    checks: [
      {
        id: 'data.orchestration.ids',
        status: 'ok',
        summary: 'ID 均可读'
      },
      {
        id: 'data.orchestration.references',
        status: 'warn',
        summary: '存在未解析引用',
        details: { count: 2, sample: ['run-1', 'task-2'] }
      }
    ]
  },
  sources: {
    status: 'ok',
    checks: [{ id: 'sources.bridge', status: 'ok', summary: 'Bridge 正常' }]
  }
};

describe('healthUtils', () => {
  it('兼容 {report} 包裹与直接 report 响应', () => {
    expect(normalizeHealthReport({ ok: true, report })).toEqual(report);
    expect(normalizeHealthReport({ ok: true, ...report })).toEqual(report);
    expect(normalizeHealthReport(report)).toEqual(report);
  });

  it('非法输入与缺失字段安全返回 null 或空 section，不抛错', () => {
    expect(normalizeHealthReport(null)).toBeNull();
    expect(normalizeHealthReport(undefined)).toBeNull();
    expect(normalizeHealthReport([])).toBeNull();
    expect(normalizeHealthReport('not-json')).toBeNull();
    expect(normalizeHealthReport({ ok: true })).toBeNull();
    expect(normalizeHealthReport({ ok: false, error: 'unauthorized' })).toBeNull();
    expect(normalizeHealthReport({ ok: true, report: null })).toBeNull();

    expect(normalizeHealthReport({ overall: 'ok' })).toEqual({ overall: 'ok' });
    expect(
      normalizeHealthReport({
        overall: 'warn',
        data: null,
        sources: 'invalid'
      })
    ).toEqual({ overall: 'warn' });
  });

  it('保留未知检查状态和小写原始码，缺失状态归为 unknown', () => {
    const normalized = normalizeHealthReport({
      overall: 'warn',
      data: {
        checks: [
          { id: 'data.unknown', status: 'Maintenance', summary: '未知状态' },
          { id: 'data.missing-status' },
          { id: '', status: 'ok', summary: '无 id 项会被忽略' },
          null,
          'invalid'
        ]
      }
    });

    expect(normalized?.data?.checks).toEqual([
      { id: 'data.unknown', status: 'Maintenance', summary: '未知状态' },
      { id: 'data.missing-status', status: 'unknown' }
    ]);
    expect(overallStatus(normalized)).toBe('warn');
  });

  it('overallStatus 归一已知状态并从缺失 overall 的报告推导，overallLabel 输出中文', () => {
    expect(overallStatus({ overall: 'OK' })).toBe('ok');
    expect(overallStatus({ overall: ' warning ' })).toBe('unknown');
    expect(overallStatus({ overall: 'WARN' })).toBe('warn');
    expect(overallStatus({ overall: 'error' })).toBe('error');
    expect(overallStatus({ overall: 'maintenance' })).toBe('unknown');
    expect(overallStatus(null)).toBe('unknown');
    expect(
      overallStatus({
        data: { status: 'ok' },
        sources: {
          checks: [{ id: 'sources.bridge', status: 'error', summary: '不可达' }]
        }
      })
    ).toBe('error');
    expect(
      overallStatus({
        data: { checks: [{ id: 'a', status: 'ok' }] },
        sources: { status: 'ok', checks: [{ id: 'b', status: 'ok' }] }
      })
    ).toBe('ok');

    expect(overallLabel('ok')).toBe('全部正常');
    expect(overallLabel('warn')).toBe('有提醒');
    expect(overallLabel('error')).toBe('发现问题');
    expect(overallLabel('unknown')).toBe('未知');
    expect(overallLabel('unexpected')).toBe('未知');
  });

  it('checkStatusLabel、sectionTitle 与 formatGeneratedAt 按契约工作', () => {
    expect(checkStatusLabel('ok')).toBe('通过');
    expect(checkStatusLabel('WARN')).toBe('提醒');
    expect(checkStatusLabel('error')).toBe('错误');
    expect(checkStatusLabel('skip')).toBe('跳过');
    expect(checkStatusLabel('maintenance')).toBe('maintenance');
    expect(checkStatusLabel('unknown')).toBe('unknown');
    expect(checkStatusLabel('')).toBe('未知');

    expect(sectionTitle('data')).toBe('数据验证');
    expect(sectionTitle('sources')).toBe('数据源验证');
    expect(sectionTitle('custom')).toBe('custom');

    const iso = '2026-12-16T08:00:00Z';
    expect(formatGeneratedAt(iso)).toBe(formatTime(iso));
    expect(formatGeneratedAt('not-a-date')).toBe('not-a-date');
    expect(formatGeneratedAt('')).toBe('');
    expect(formatGeneratedAt(null)).toBe('');
  });

  it('汇总 ok/warn/error/skip/未知状态，并支持无 checks 的 counts', () => {
    const checks = [
      { id: 'a', status: 'ok' },
      { id: 'b', status: 'WARN' },
      { id: 'c', status: 'error' },
      { id: 'd', status: 'skip' },
      { id: 'e', status: 'maintenance' }
    ];
    const counts = summarizeHealthChecks(checks);
    expect(counts).toEqual({
      total: 5,
      ok: 1,
      warn: 1,
      error: 1,
      skip: 1,
      unknown: 1
    });
    expect(formatHealthCounts(counts)).toBe('共 5 项：1 通过 / 1 提醒 / 1 错误 / 1 跳过 / 1 未知');
    expect(
      formatHealthCounts(
        summarizeHealthChecks([
          { id: 'a', status: 'ok' },
          { id: 'b', status: 'ok' }
        ])
      )
    ).toBe('共 2 项：2 通过 / 0 提醒 / 0 错误 / 0 跳过');

    const fromCounts = countHealthSection({
      counts: { ok: 2, warn: 1, error: 0, skip: 1 }
    });
    expect(fromCounts).toEqual({
      total: 4,
      ok: 2,
      warn: 1,
      error: 0,
      skip: 1,
      unknown: 0
    });
    expect(
      formatExtraHealthCounts({
        ok: 2,
        filesScanned: 12,
        nested: { ok: 3 },
        skippedProviders: false
      })
    ).toBe('filesScanned: 12 · skippedProviders: 否');
    expect(formatExtraHealthCounts({ nested: { ok: 3 } })).toBe('');
  });

  it('分区状态可从显式状态、checks 或 counts 推导', () => {
    expect(sectionOverallStatus(undefined)).toBe('unknown');
    expect(sectionOverallStatus({ status: 'WARN' })).toBe('warn');
    expect(sectionOverallStatus({ checks: [{ id: 'a', status: 'error' }] })).toBe('error');
    expect(sectionOverallStatus({ checks: [{ id: 'a', status: 'skip' }] })).toBe('unknown');
    expect(sectionOverallStatus({ counts: { ok: 1, warn: 1 } })).toBe('warn');
  });

  it('常见 check id 映射中文名称，未知 id 保留原文', () => {
    expect(checkDisplayName('data.orchestration.ids')).toBe('编排 ID 完整性');
    expect(checkDisplayName('data.orchestration.references')).toBe('编排引用完整性');
    expect(checkDisplayName('data.orchestration.statuses')).toBe('编排状态有效性');
    expect(checkDisplayName('data.orchestration.timestamps')).toBe('编排时间戳顺序');
    expect(checkDisplayName('data.orchestration.coordinator')).toBe('协调者状态');
    expect(checkDisplayName('data.code-workspaces.files')).toBe('代码工作区结构');
    expect(checkDisplayName('data.secrets.leak-scan')).toBe('密钥泄露扫描');
    expect(checkDisplayName('sources.providers.file')).toBe('Provider 配置文件');
    expect(checkDisplayName('sources.providers.permissions')).toBe('Provider 文件权限');
    expect(checkDisplayName('sources.providers.structure')).toBe('Provider 配置结构');
    expect(checkDisplayName('sources.local-agents')).toBe('本地 Agent 配置');
    expect(checkDisplayName('sources.workspaces')).toBe('工作区数据源');
    expect(checkDisplayName('sources.bridge')).toBe('Bridge 服务');
    expect(checkDisplayName('data.custom.very-long-id')).toBe('data.custom.very-long-id');
  });

  it('details 仅对空值隐藏，并安全序列化循环引用、BigInt 与特殊字符', () => {
    expect(hasHealthDetails(undefined)).toBe(false);
    expect(hasHealthDetails(null)).toBe(false);
    expect(hasHealthDetails({})).toBe(false);
    expect(hasHealthDetails([])).toBe(false);
    expect(hasHealthDetails('')).toBe(false);
    expect(hasHealthDetails({ count: 2 })).toBe(true);
    expect(formatHealthDetails({})).toBeNull();

    const cyclic: Record<string, unknown> = { label: '<script>alert(1)</script>' };
    cyclic.self = cyclic;
    const formatted = formatHealthDetails({ cyclic, big: 12n });
    expect(formatted).toContain('"label": "<script>alert(1)</script>"');
    expect(formatted).toContain('"self": "[循环引用]"');
    expect(formatted).toContain('"big": "12"');
    expect(formatted).not.toContain('[object Object]');
  });

  it('formatBytes 覆盖 B/KB/MB/GB 与 0 边界', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(1024 * 1024 * 1.25)).toBe('1.3 MB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1 GB');
    expect(formatBytes(-10)).toBe('0 B');
    expect(formatBytes('2048')).toBe('2 KB');
    expect(formatBytes(null)).toBe('0 B');
  });

  it('summarizeGovernanceReport 生成预览、执行与带 errors 的文案', () => {
    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: true,
        governanceWouldFreeBytes: 2048,
        archivesWouldPrune: 2,
        backupsWouldPrune: 1,
        bridgeStatesWouldPrune: 3,
        logsWouldArchive: 4,
        logsRotated: 5,
        errors: []
      })
    ).toBe('预览：可释放 2 KB（归档 2、备份 1、桥状态 3）；日志将归档 4 个 / 轮转 5 个');

    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: false,
        governanceFreedBytes: 1024,
        archivesPruned: 1,
        backupsPruned: 1,
        bridgeStatesPruned: 1,
        databasesVacuumed: 1,
        databaseBytesBefore: 4096,
        databaseBytesAfter: 2048,
        logsArchived: 2,
        logsRotated: 3,
        errors: ['archive failed', 'vacuum skipped']
      })
    ).toBe(
      '已释放 1 KB（归档 1、备份 1、桥状态 1、数据库 VACUUM 1：4 KB → 2 KB）；日志归档 2 个、轮转 3 个；错误：archive failed；vacuum skipped'
    );

    expect(
      summarizeGovernanceReport({
        dryRun: true,
        governance: {
          wouldFreeBytes: 4096,
          archives: { wouldDelete: 1 },
          backups: { wouldDelete: 2 },
          bridgeStates: { wouldDelete: 3 },
          errors: ['governance warning']
        },
        logsWouldArchive: 0,
        logsRotated: 1,
        errors: []
      })
    ).toBe(
      '预览：可释放 4 KB（归档 1、备份 2、桥状态 3）；日志将归档 0 个 / 轮转 1 个；错误：governance warning'
    );

    expect(summarizeGovernanceReport(null)).toBe('');
  });

  it('summarizeGovernanceReport 存在证据字段时追加证据文案，缺失时保持旧文案', () => {
    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: true,
        governanceWouldFreeBytes: 2048,
        archivesWouldPrune: 2,
        backupsWouldPrune: 1,
        bridgeStatesWouldPrune: 3,
        evidenceWouldPrune: 7,
        logsWouldArchive: 4,
        logsRotated: 5,
        errors: []
      })
    ).toBe(
      '预览：可释放 2 KB（归档 2、备份 1、桥状态 3）；日志将归档 4 个 / 轮转 5 个；证据将清理 7 行'
    );

    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: false,
        governanceFreedBytes: 1024,
        archivesPruned: 1,
        backupsPruned: 1,
        bridgeStatesPruned: 1,
        databasesVacuumed: 1,
        databaseBytesBefore: 4096,
        databaseBytesAfter: 2048,
        evidencePruned: 5,
        logsArchived: 2,
        logsRotated: 3,
        errors: []
      })
    ).toBe(
      '已释放 1 KB（归档 1、备份 1、桥状态 1、数据库 VACUUM 1：4 KB → 2 KB）；日志归档 2 个、轮转 3 个、证据清理 5 行'
    );

    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: true,
        governanceWouldFreeBytes: 2048,
        archivesWouldPrune: 2,
        backupsWouldPrune: 1,
        bridgeStatesWouldPrune: 3,
        evidenceWouldPrune: 0,
        logsWouldArchive: 4,
        logsRotated: 5,
        errors: []
      })
    ).toBe('预览：可释放 2 KB（归档 2、备份 1、桥状态 3）；日志将归档 4 个 / 轮转 5 个');

    expect(
      summarizeGovernanceReport({
        dryRun: true,
        governance: {
          wouldFreeBytes: 4096,
          archives: { wouldDelete: 1 },
          backups: { wouldDelete: 2 },
          bridgeStates: { wouldDelete: 3 },
          evidence: { wouldDelete: 3 },
          errors: []
        },
        logsWouldArchive: 0,
        logsRotated: 1,
        errors: []
      })
    ).toBe(
      '预览：可释放 4 KB（归档 1、备份 2、桥状态 3）；日志将归档 0 个 / 轮转 1 个；证据将清理 3 行'
    );

    expect(
      summarizeGovernanceReport({
        dryRun: false,
        governance: {
          freedBytes: 1024,
          archives: { deleted: 1 },
          backups: { deleted: 1 },
          bridgeStates: { deleted: 1 },
          evidence: { deleted: 4 },
          databases: { vacuumed: 1, bytesBefore: 4096, bytesAfter: 2048 },
          errors: []
        },
        logsArchived: 2,
        logsRotated: 3,
        errors: []
      })
    ).toContain('证据清理 4 行');
  });

  it('summarizeGovernanceHistory 覆盖空、单条、多条增长/下降/持平与精度', () => {
    expect(summarizeGovernanceHistory([])).toBe('暂无治理历史');
    expect(summarizeGovernanceHistory(null)).toBe('暂无治理历史');
    expect(summarizeGovernanceHistory(undefined)).toBe('暂无治理历史');

    const entry = (
      ts: string,
      totalBytes: number,
      overrides: Partial<RetentionHistoryEntry> = {}
    ): RetentionHistoryEntry => ({
      ts,
      kind: 'snapshot',
      totalBytes,
      totalFiles: 1,
      freedBytes: 0,
      ...overrides
    });

    expect(summarizeGovernanceHistory([entry('2026-12-29T04:00:00Z', 2048)])).toBe(
      '共 1 条记录：2 KB'
    );

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 1024),
        entry('2026-12-29T04:05:00Z', 3072)
      ])
    ).toBe('共 2 条记录：最近 3 KB，较最早 +2 KB（+200%）');

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 4096),
        entry('2026-12-29T04:05:00Z', 1024)
      ])
    ).toBe('共 2 条记录：最近 1 KB，较最早 -3 KB（-75%）');

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 2048),
        entry('2026-12-29T04:05:00Z', 2048)
      ])
    ).toBe('共 2 条记录：最近 2 KB，较最早 持平');

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 100000),
        entry('2026-12-29T04:05:00Z', 100010)
      ])
    ).toBe('共 2 条记录：最近 97.7 KB，较最早 +10 B（0%）');

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 3072),
        entry('2026-12-29T04:05:00Z', 4096)
      ])
    ).toBe('共 2 条记录：最近 4 KB，较最早 +1 KB（+33%）');
  });

  it('summarizeGovernanceHistory 存在 cleanup 时追加最近清理释放', () => {
    const entry = (
      ts: string,
      totalBytes: number,
      overrides: Partial<RetentionHistoryEntry> = {}
    ): RetentionHistoryEntry => ({
      ts,
      kind: 'snapshot',
      totalBytes,
      totalFiles: 1,
      freedBytes: 0,
      ...overrides
    });

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 2048),
        entry('2026-12-29T04:05:00Z', 1024, { kind: 'cleanup', freedBytes: 512 }),
        entry('2026-12-29T04:10:00Z', 1024),
        entry('2026-12-29T04:15:00Z', 1024, { kind: 'cleanup', freedBytes: 1536 }),
        entry('2026-12-29T04:20:00Z', 1024)
      ])
    ).toBe('共 5 条记录：最近 1 KB，较最早 -1 KB（-50%）；最近清理释放 1.5 KB');

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:00:00Z', 1024),
        entry('2026-12-29T04:05:00Z', 2048, { kind: 'cleanup', freedBytes: 1024 })
      ])
    ).toBe('共 2 条记录：最近 2 KB，较最早 +1 KB（+100%）；最近清理释放 1 KB');

    expect(
      summarizeGovernanceHistory([
        entry('2026-12-29T04:05:00Z', 2048, { kind: 'cleanup', freedBytes: 1024 })
      ])
    ).toBe('共 1 条记录：2 KB；最近清理释放 1 KB');
  });

  it('formatHistoryTime 输出 MM-DD HH:mm 并容错', () => {
    expect(formatHistoryTime('2026-12-29T04:05:00Z')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(formatHistoryTime('not-a-date')).toBe('not-a-date');
    expect(formatHistoryTime('')).toBe('');
    expect(formatHistoryTime(null)).toBe('');
  });

  it('summarizeGovernanceReport 有审批归档字段时追加文案，零值或缺省不加', () => {
    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: true,
        governanceWouldFreeBytes: 2048,
        archivesWouldPrune: 2,
        backupsWouldPrune: 1,
        bridgeStatesWouldPrune: 3,
        logsWouldArchive: 4,
        logsRotated: 5,
        approvalLogsWouldArchive: 2,
        approvalWorktreesWouldArchive: 1,
        errors: []
      })
    ).toBe(
      '预览：可释放 2 KB（归档 2、备份 1、桥状态 3）；日志将归档 4 个 / 轮转 5 个；审批日志将归档 2 个；审批工作树将归档 1 个'
    );

    expect(
      summarizeGovernanceReport({
        ok: true,
        dryRun: false,
        governanceFreedBytes: 1024,
        archivesPruned: 1,
        backupsPruned: 1,
        bridgeStatesPruned: 1,
        databasesVacuumed: 1,
        databaseBytesBefore: 4096,
        databaseBytesAfter: 2048,
        evidencePruned: 5,
        logsArchived: 2,
        logsRotated: 3,
        approvalLogsArchived: 3,
        approvalWorktreesArchived: 2,
        errors: []
      })
    ).toBe(
      '已释放 1 KB（归档 1、备份 1、桥状态 1、数据库 VACUUM 1：4 KB → 2 KB）；日志归档 2 个、轮转 3 个、证据清理 5 行、审批日志归档 3 个、审批工作树归档 2 个'
    );

    expect(
      summarizeGovernanceReport({
        dryRun: true,
        governance: {
          wouldFreeBytes: 4096,
          archives: { wouldDelete: 1 },
          backups: { wouldDelete: 2 },
          bridgeStates: { wouldDelete: 3 },
          errors: []
        },
        logsWouldArchive: 0,
        logsRotated: 1,
        approvalLogsWouldArchive: 0,
        approvalWorktreesWouldArchive: 0,
        errors: []
      })
    ).toBe('预览：可释放 4 KB（归档 1、备份 2、桥状态 3）；日志将归档 0 个 / 轮转 1 个');

    expect(
      summarizeGovernanceReport({
        dryRun: false,
        governance: {
          freedBytes: 1024,
          archives: { deleted: 1 },
          backups: { deleted: 1 },
          bridgeStates: { deleted: 1 },
          databases: { vacuumed: 1, bytesBefore: 4096, bytesAfter: 2048 },
          errors: []
        },
        logsArchived: 2,
        logsRotated: 3,
        approvalLogsArchived: 0,
        approvalWorktreesArchived: 0,
        errors: []
      })
    ).toBe(
      '已释放 1 KB（归档 1、备份 1、桥状态 1、数据库 VACUUM 1：4 KB → 2 KB）；日志归档 2 个、轮转 3 个'
    );
  });

  describe('留存策略设置辅助', () => {
    const policyDefaults: Record<string, number | boolean> = {
      keepRuns: 80,
      keepTasks: 2000,
      logKeepFiles: 120,
      logArchiveDays: 14,
      archiveKeepCount: 20,
      archiveMaxAgeDays: 60,
      backupKeepUpdater: 1,
      backupMaxAgeDays: 14,
      bridgeStateMaxAgeDays: 7,
      evidenceKeepDays: 14,
      approvalLogArchiveDays: 7,
      approvalWorktreeArchiveDays: 14,
      vacuumDatabases: true
    };

    const policyBounds: Record<string, [number, number]> = {
      keepRuns: [1, 10000],
      logKeepFiles: [1, 5000],
      logArchiveDays: [1, 3650],
      archiveKeepCount: [1, 500],
      archiveMaxAgeDays: [1, 3650],
      backupMaxAgeDays: [1, 3650],
      bridgeStateMaxAgeDays: [1, 365],
      evidenceKeepDays: [1, 3650],
      approvalLogArchiveDays: [0, 365],
      approvalWorktreeArchiveDays: [0, 365]
    };

    function makeSettings(
      overrides: Record<string, number | boolean> = {}
    ): RetentionPolicySettings {
      return {
        overrides,
        effective: { ...policyDefaults, ...overrides },
        defaults: { ...policyDefaults },
        bounds: { ...policyBounds },
        settingsPath: 'data-retention-settings.json'
      };
    }

    it('normalizeRetentionPolicySettings 解析响应并缺省补齐 bounds', () => {
      const normalized = normalizeRetentionPolicySettings({
        ok: true,
        settings: {
          overrides: { evidenceKeepDays: 7 },
          effective: { ...policyDefaults, evidenceKeepDays: 7 },
          defaults: policyDefaults,
          bounds: { evidenceKeepDays: [1, 30] },
          settingsPath: 'data-retention-settings.json'
        }
      });
      expect(normalized).not.toBeNull();
      expect(normalized?.overrides).toEqual({ evidenceKeepDays: 7 });
      expect(normalized?.bounds.evidenceKeepDays).toEqual([1, 30]);
      expect(normalized?.bounds.archiveKeepCount).toEqual([1, 500]);
      expect(normalized?.settingsPath).toBe('data-retention-settings.json');

      expect(normalizeRetentionPolicySettings({ ok: false })).toBeNull();
      expect(normalizeRetentionPolicySettings(null)).toBeNull();
      expect(normalizeRetentionPolicySettings({ ok: true })).toBeNull();
      expect(resolveRetentionPolicyBounds({ keepRuns: ['bad', 10] }).keepRuns).toEqual([0, 10000]);
    });

    it('retentionPolicyFormFromSettings 回填 effective 值并在缺失时回退 defaults', () => {
      const form = retentionPolicyFormFromSettings({
        overrides: {},
        effective: { evidenceKeepDays: 7, vacuumDatabases: false },
        defaults: policyDefaults,
        bounds: policyBounds
      });
      expect(form.values.evidenceKeepDays).toBe('7');
      expect(form.values.keepRuns).toBe('80');
      expect(form.values.archiveKeepCount).toBe('20');
      expect(form.vacuumDatabases).toBe(false);

      const fallback = retentionPolicyFormFromSettings({
        overrides: {},
        effective: {},
        defaults: policyDefaults,
        bounds: policyBounds
      });
      expect(fallback.values.evidenceKeepDays).toBe('14');
      expect(fallback.vacuumDatabases).toBe(true);
    });

    it('buildRetentionOverrides 只提交差异并移除与默认值相等的键', () => {
      const settings = makeSettings();
      const form = retentionPolicyFormFromSettings(settings);
      form.values.evidenceKeepDays = '7';
      expect(buildRetentionOverrides(settings, form)).toEqual({
        ok: true,
        overrides: { evidenceKeepDays: 7 }
      });

      const overridden = makeSettings({ evidenceKeepDays: 7 });
      const unchanged = retentionPolicyFormFromSettings(overridden);
      expect(buildRetentionOverrides(overridden, unchanged)).toEqual({
        ok: true,
        overrides: { evidenceKeepDays: 7 }
      });

      const backToDefault = retentionPolicyFormFromSettings(overridden);
      backToDefault.values.evidenceKeepDays = '14';
      expect(buildRetentionOverrides(overridden, backToDefault)).toEqual({
        ok: true,
        overrides: {}
      });

      const cleared = retentionPolicyFormFromSettings(overridden);
      cleared.values.evidenceKeepDays = '';
      expect(buildRetentionOverrides(overridden, cleared)).toEqual({ ok: true, overrides: {} });
    });

    it('buildRetentionOverrides 保留服务端其它 override 键并处理 VACUUM 布尔项', () => {
      const settings = makeSettings({
        keepTasks: 1234,
        backupKeepUpdater: 2,
        evidenceKeepDays: 7
      });
      const form = retentionPolicyFormFromSettings(settings);
      form.values.evidenceKeepDays = '5';
      form.vacuumDatabases = false;
      expect(buildRetentionOverrides(settings, form)).toEqual({
        ok: true,
        overrides: {
          keepTasks: 1234,
          backupKeepUpdater: 2,
          evidenceKeepDays: 5,
          vacuumDatabases: false
        }
      });

      form.vacuumDatabases = true;
      expect(buildRetentionOverrides(settings, form)).toEqual({
        ok: true,
        overrides: { keepTasks: 1234, backupKeepUpdater: 2, evidenceKeepDays: 5 }
      });
    });

    it('buildRetentionOverrides 校验非整数与越界并返回含「不合法」的错误', () => {
      const settings = makeSettings();
      for (const raw of ['abc', '1.5', '0', '3651', '-1']) {
        const form = retentionPolicyFormFromSettings(settings);
        form.values.evidenceKeepDays = raw;
        const result = buildRetentionOverrides(settings, form);
        expect(result.ok).toBe(false);
        expect(result.error).toContain('不合法');
      }

      const tightBounds = makeSettings();
      tightBounds.bounds = { ...policyBounds, evidenceKeepDays: [1, 30] };
      const validForm = retentionPolicyFormFromSettings(tightBounds);
      validForm.values.evidenceKeepDays = '30';
      expect(buildRetentionOverrides(tightBounds, validForm)).toEqual({
        ok: true,
        overrides: { evidenceKeepDays: 30 }
      });
      validForm.values.evidenceKeepDays = '31';
      expect(buildRetentionOverrides(tightBounds, validForm).ok).toBe(false);

      const hugeForm = retentionPolicyFormFromSettings(settings);
      hugeForm.values.keepRuns = '10001';
      expect(buildRetentionOverrides(settings, hugeForm).ok).toBe(false);
    });

    it('待验收归档两项回填 7/14、支持差异保存与 0..365 校验，旧响应缺省回退默认值', () => {
      const settings = makeSettings();
      const form = retentionPolicyFormFromSettings(settings);
      expect(form.values.approvalLogArchiveDays).toBe('7');
      expect(form.values.approvalWorktreeArchiveDays).toBe('14');

      form.values.approvalLogArchiveDays = '0';
      form.values.approvalWorktreeArchiveDays = '365';
      expect(buildRetentionOverrides(settings, form)).toEqual({
        ok: true,
        overrides: { approvalLogArchiveDays: 0, approvalWorktreeArchiveDays: 365 }
      });

      form.values.approvalLogArchiveDays = '3';
      form.values.approvalWorktreeArchiveDays = '30';
      expect(buildRetentionOverrides(settings, form)).toEqual({
        ok: true,
        overrides: { approvalLogArchiveDays: 3, approvalWorktreeArchiveDays: 30 }
      });

      for (const raw of ['-1', '366', 'abc', '1.5']) {
        const bad = retentionPolicyFormFromSettings(settings);
        bad.values.approvalLogArchiveDays = raw;
        const result = buildRetentionOverrides(settings, bad);
        expect(result.ok).toBe(false);
        expect(result.error).toContain('不合法');
      }
      const badWorktree = retentionPolicyFormFromSettings(settings);
      badWorktree.values.approvalWorktreeArchiveDays = '366';
      expect(buildRetentionOverrides(settings, badWorktree).ok).toBe(false);

      const legacy: RetentionPolicySettings = {
        overrides: {},
        effective: {},
        defaults: {},
        bounds: {}
      };
      const legacyForm = retentionPolicyFormFromSettings(legacy);
      expect(legacyForm.values.approvalLogArchiveDays).toBe('7');
      expect(legacyForm.values.approvalWorktreeArchiveDays).toBe('14');
      expect(buildRetentionOverrides(legacy, legacyForm)).toEqual({ ok: true, overrides: {} });
    });
  });
});
