import { describe, expect, it } from 'vitest';
import type { AgentEvent, AgentRuntimeInfo, AgentSessionDiff } from '../../api/types';
import {
  buildSessionDiffOverview,
  buildThreadItems,
  eventRenderKey,
  extractPermissionEntries,
  extractPendingPermissions,
  formatActionError,
  formatCost,
  formatDuration,
  formatPermissionDecision,
  formatPermissionMode,
  formatRelativeOrLocalTime,
  formatSessionStatus,
  formatToolInputSummary,
  isAgentAvailable,
  mergeEvents,
  sanitizeEventMessage,
  truncateToolResult
} from './sessionUtils';

function event(seq: number, type: string, extra: Record<string, unknown> = {}): AgentEvent {
  return {
    seq,
    ts: `2026-12-18T08:00:${String(seq).padStart(2, '0')}.000Z`,
    type,
    ...extra
  };
}

describe('sessionUtils', () => {
  it('formats session statuses, permission modes, durations, costs and local time', () => {
    expect(formatSessionStatus('starting')).toBe('启动中');
    expect(formatSessionStatus('idle')).toBe('空闲');
    expect(formatSessionStatus('running')).toBe('运行中');
    expect(formatSessionStatus('waiting_permission')).toBe('等待审批');
    expect(formatSessionStatus('exited')).toBe('已退出');
    expect(formatSessionStatus('failed')).toBe('失败');
    expect(formatSessionStatus('stopped')).toBe('已停止');
    expect(formatSessionStatus('mystery')).toBe('未知状态');

    expect(formatPermissionMode('supervised')).toBe('每次操作前确认');
    expect(formatPermissionMode('auto-edits')).toContain('推荐');
    expect(formatPermissionMode('auto-edits', true)).toBe('自动接受文件编辑');
    expect(formatPermissionMode('auto')).toBe('全自动');
    expect(formatPermissionDecision('allow')).toBe('已允许');
    expect(formatPermissionDecision('allow_always')).toBe('已始终允许');
    expect(formatPermissionDecision('deny')).toBe('已拒绝');

    expect(formatDuration(850)).toBe('850ms');
    expect(formatDuration(1200)).toBe('1.2s');
    expect(formatDuration(65_000)).toBe('1m 5s');
    expect(formatCost(0.08)).toBe('$0.08');
    expect(formatCost(undefined)).toBe('');

    const now = Date.parse('2026-12-18T08:05:00.000Z');
    expect(formatRelativeOrLocalTime('2026-12-18T08:04:45.000Z', now)).toBe('刚刚');
    expect(formatRelativeOrLocalTime('2026-12-18T08:02:00.000Z', now)).toBe('3 分钟前');
    const localOlderDate = new Date(2026, 11, 15, 10, 0, 0).toISOString();
    expect(formatRelativeOrLocalTime(localOlderDate, now)).toContain('10:00');
  });

  it('detects agent availability and formats tool input summaries', () => {
    const availableAgent: AgentRuntimeInfo = {
      id: 'claude',
      name: 'Claude Code',
      available: true,
      found: true
    };
    const missingAgent: AgentRuntimeInfo = {
      id: 'codex',
      name: 'Codex CLI',
      available: false,
      found: false,
      reason: '未安装'
    };
    expect(isAgentAvailable(availableAgent)).toBe(true);
    expect(isAgentAvailable(missingAgent)).toBe(false);

    expect(formatToolInputSummary('Bash', { command: 'pnpm test --run\nsecond line' })).toBe(
      'pnpm test --run'
    );
    expect(formatToolInputSummary('Edit', { file_path: 'web/src/App.tsx' })).toBe(
      'web/src/App.tsx'
    );
    expect(formatToolInputSummary('Grep', { pattern: 'TODO', path: 'web/src' })).toBe(
      'TODO · web/src'
    );
    const unknown = formatToolInputSummary('Custom', { alpha: 1, nested: { ok: true } });
    expect(unknown).toContain('alpha');
    expect(unknown).toContain('ok');
  });

  it('merges events by seq, sorts ascending and enforces the retention limit', () => {
    const merged = mergeEvents(
      [event(2, 'assistant_text', { text: 'old' }), event(1, 'user_message', { text: 'one' })],
      [event(2, 'assistant_text', { text: 'new' }), event(3, 'exited')]
    );
    expect(merged.map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(merged[1].text).toBe('new');

    const limited = mergeEvents(
      [],
      [event(1, 'user_message'), event(2, 'user_message'), event(3, 'user_message')],
      2
    );
    expect(limited.map((item) => item.seq)).toEqual([2, 3]);
  });

  it('derives pending permission requests and pairs resolved events by requestId', () => {
    const events = [
      event(1, 'permission_request', {
        requestId: 'req-1',
        toolName: 'Bash',
        input: { command: 'ls' }
      }),
      event(2, 'permission_request', {
        requestId: 'req-2',
        toolName: 'Edit',
        input: { file_path: 'a.ts' }
      }),
      event(3, 'permission_resolved', { requestId: 'req-1', decision: 'allow' })
    ];

    const entries = extractPermissionEntries(events);
    expect(entries).toHaveLength(2);
    expect(entries[0].resolved?.decision).toBe('allow');
    expect(entries[1].resolved).toBeUndefined();
    expect(extractPendingPermissions(events).map((entry) => entry.requestId)).toEqual(['req-2']);
  });

  it('pairs tool results by toolUseId, falls back to the most recent unpaired tool, and skips unknown events', () => {
    const events = [
      event(1, 'tool_use', {
        toolUseId: 'tool-a',
        name: 'Bash',
        input: { command: 'pnpm test' }
      }),
      event(2, 'tool_result', { toolUseId: 'tool-a', content: 'PASS' }),
      event(3, 'tool_use', { toolUseId: 'tool-b', name: 'Read', input: { file_path: 'a.ts' } }),
      event(4, 'tool_result', { content: 'file content' }),
      event(5, 'mystery_event', { secret: true }),
      event(6, 'permission_request', {
        requestId: 'perm-1',
        toolName: 'Edit',
        input: { file_path: 'a.ts' }
      }),
      event(7, 'tool_use', { name: 'Bash', input: { command: 'unmatched' } }),
      event(8, 'tool_result', { toolUseId: 'missing', content: 'standalone' })
    ];

    const items = buildThreadItems(events);
    expect(items).toHaveLength(4);
    expect(items[0].kind).toBe('tool');
    expect(items[0].kind === 'tool' && items[0].result?.seq).toBe(2);
    expect(items[1].kind === 'tool' && items[1].result?.seq).toBe(4);
    expect(items[2].kind).toBe('event');
    expect(items[2].event.type).toBe('permission_request');
    expect(items[3].kind === 'tool' && items[3].result?.seq).toBe(8);
  });

  it('truncates long tool results, removes stack frames, and produces stable render keys', () => {
    const truncated = truncateToolResult('a'.repeat(3001), 3000);
    expect(truncated.truncated).toBe(true);
    expect(truncated.text.startsWith('a'.repeat(3000))).toBe(true);
    expect(truncated.text.endsWith('…')).toBe(true);

    const clean = sanitizeEventMessage(
      '启动失败\n    at Object.run (/tmp/a.js:10:2)\n    at async main (/tmp/b.js:2:1)'
    );
    expect(clean).toBe('启动失败');

    const error = Object.assign(new Error('network'), { code: 'ECONNRESET' });
    expect(formatActionError(error, '发送失败，请重试')).toBe(
      '发送失败，请重试（错误码：ECONNRESET）'
    );
    expect(formatActionError(new Error('连接超时'), '发送失败，请重试')).toBe(
      '发送失败，请重试：连接超时'
    );

    expect(eventRenderKey(event(7, 'assistant_text'))).toBe('assistant_text-7');
    expect(eventRenderKey({ seq: Number.NaN, ts: '', type: 'unknown' }, 3)).toBe('unknown-no-ts-3');
  });

  it('builds a diff overview for empty, status and truncated payloads', () => {
    const empty: AgentSessionDiff = { files: [] };
    expect(buildSessionDiffOverview(empty).empty).toBe(true);

    const diff: AgentSessionDiff = {
      summary: '2 个文件已修改',
      stat: ' web/a.ts | 2 +-',
      patch: 'diff --git a/web/a.ts b/web/a.ts',
      truncated: true,
      files: [{ path: 'web/a.ts', status: 'M', additions: 2, deletions: 1 }]
    };
    const overview = buildSessionDiffOverview(diff);
    expect(overview.empty).toBe(false);
    expect(overview.truncated).toBe(true);
    expect(overview.files[0].path).toBe('web/a.ts');
    expect(overview.summary).toContain('2 个文件');
  });
});
