import { describe, expect, it } from 'vitest';
import { formatTime } from '../../utils/format';
import {
  checkDisplayName,
  checkStatusLabel,
  countHealthSection,
  formatBytes,
  formatExtraHealthCounts,
  formatGeneratedAt,
  formatHealthCounts,
  formatHealthDetails,
  hasHealthDetails,
  normalizeHealthReport,
  overallLabel,
  overallStatus,
  sectionOverallStatus,
  sectionTitle,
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
});
