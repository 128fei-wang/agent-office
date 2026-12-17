import { describe, expect, it } from 'vitest';
import {
  actionLabel,
  formatDateTime,
  formatInterval,
  mcpSecretKeys,
  mcpTransportSummary,
  parseArgLines,
  parseKeyValueLines,
  triggerLabel
} from './ecosystemUtils';

describe('ecosystemUtils', () => {
  it('formats trigger and action labels', () => {
    expect(formatInterval(0)).toBe('未设置');
    expect(formatInterval(45)).toBe('45 秒');
    expect(formatInterval(600)).toBe('10 分钟');
    expect(formatInterval(7200)).toBe('2 小时');
    expect(triggerLabel({ type: 'webhook' })).toBe('Webhook');
    expect(triggerLabel({ type: 'interval', everySeconds: 60 })).toBe('定时 · 每 1 分钟');
    expect(triggerLabel(undefined)).toBe('未知触发');
    expect(actionLabel({ type: 'start_workflow', workflowId: 'wf-1' })).toBe('启动工作流 · wf-1');
    expect(actionLabel({ type: 'create_run', workspaceId: 'ws-1' })).toBe('创建 Run · ws-1');
    expect(actionLabel({ type: 'other' })).toBe('other');
  });

  it('parses args and key/value lines', () => {
    expect(parseArgLines(' --flag\n\nvalue \n')).toEqual(['--flag', 'value']);
    expect(parseKeyValueLines('A=1\nB=two=3')).toEqual({ A: '1', B: 'two=3' });
    expect(parseKeyValueLines('Authorization: Bearer abc\nX-Test: 1', ':')).toEqual({
      Authorization: 'Bearer abc',
      'X-Test': '1'
    });
    expect(() => parseKeyValueLines('broken')).toThrow();
    expect(() => parseKeyValueLines(': value', ':')).toThrow();
    expect(() => parseKeyValueLines('KEY=', '=')).toThrow();
    expect(parseKeyValueLines('  \n', '=')).toEqual({});
  });

  it('summarizes MCP servers and dates', () => {
    expect(
      mcpTransportSummary({
        id: 'mcp-1',
        name: 's',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'server']
      })
    ).toBe('npx -y server');
    expect(
      mcpTransportSummary({ id: 'mcp-2', name: 'h', transport: 'http', url: 'https://x.test' })
    ).toBe('https://x.test');
    expect(
      mcpSecretKeys({
        id: 'mcp-3',
        name: 'h',
        headers: { Authorization: '***' },
        env: { TOKEN: '***' }
      })
    ).toEqual(['Authorization', 'TOKEN']);
    expect(formatDateTime('')).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('2026-12-17T06:28:44Z')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});
