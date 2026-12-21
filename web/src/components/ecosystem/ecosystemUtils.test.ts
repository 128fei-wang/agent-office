import { describe, expect, it } from 'vitest';
import {
  actionLabel,
  automationRunActionLabel,
  automationRunStatusLabel,
  automationRunTriggerLabel,
  ecosystemErrorText,
  formatDateTime,
  formatInterval,
  isMcpRunning,
  mcpHealthText,
  mcpRuntimeDetail,
  mcpRuntimeStatusLabel,
  mcpRuntimeStatusTone,
  mcpSecretKeys,
  mcpTransportSummary,
  parseArgLines,
  parseKeyValueLines,
  radarCapabilityTone,
  radarInlineParts,
  triggerLabel
} from './ecosystemUtils';

describe('ecosystemUtils', () => {
  it('formats trigger and action labels', () => {
    expect(formatInterval(0)).toBe('未设置');
    expect(formatInterval(45)).toBe('45 秒');
    expect(formatInterval(600)).toBe('10 分钟');
    expect(formatInterval(7200)).toBe('2 小时');
    expect(triggerLabel({ type: 'webhook' })).toBe('收到 Webhook 请求');
    expect(triggerLabel({ type: 'interval', everySeconds: 60 })).toBe('每 1 分钟自动运行');
    expect(triggerLabel(undefined)).toBe('未知触发');
    expect(actionLabel({ type: 'start_workflow', workflowId: 'wf-1' })).toBe('启动工作流 · wf-1');
    expect(actionLabel({ type: 'create_run', workspaceId: 'ws-1' })).toBe('创建运行任务 · ws-1');
    expect(actionLabel({ type: 'other' })).toBe('other');
    expect(automationRunStatusLabel('ok')).toBe('成功');
    expect(automationRunStatusLabel('failed')).toBe('失败');
    expect(automationRunTriggerLabel('webhook')).toBe('Webhook 触发');
    expect(automationRunActionLabel('create_run')).toBe('创建运行任务');
    expect(automationRunActionLabel('start_workflow')).toBe('启动工作流');
  });

  it('parses args and key/value lines', () => {
    expect(parseArgLines(' --flag\n\nvalue \n')).toEqual(['--flag', 'value']);
    expect(parseKeyValueLines('A=1\nB=two=3')).toEqual({ A: '1', B: 'two=3' });
    expect(parseKeyValueLines('Authorization: Bearer abc\nX-Test: 1', ':')).toEqual({
      Authorization: 'Bearer abc',
      'X-Test': '1'
    });
    expect(() => parseKeyValueLines('A=1\nbroken')).toThrow(
      '第 2 行格式不正确：Env 每行请填写 KEY=VALUE'
    );
    expect(() => parseKeyValueLines(': Bearer super-secret-token', ':')).toThrow(
      '第 1 行格式不正确：Headers 每行请填写 Name: Value'
    );
    expect(() => parseKeyValueLines('KEY=', '=')).toThrow('第 1 行缺少键或值');
    let parseError = '';
    try {
      parseKeyValueLines('broken-secret-value', '=');
    } catch (error) {
      parseError = error instanceof Error ? error.message : String(error);
    }
    expect(parseError).toContain('第 1 行格式不正确');
    expect(parseError).not.toContain('broken-secret-value');
    expect(parseKeyValueLines('  \n', '=')).toEqual({});
  });

  it('turns API codes and field errors into readable Chinese copy', () => {
    const badName = Object.assign(new Error('bad_name (400)：name is required'), {
      code: 'bad_name',
      status: 400
    });
    expect(ecosystemErrorText(badName)).toMatch(/^请填写/);
    expect(ecosystemErrorText(badName)).toContain('bad_name');

    const fieldError = Object.assign(new Error('bad_input (400)：url must be an http(s) URL'), {
      code: 'bad_input'
    });
    expect(ecosystemErrorText(fieldError)).toMatch(/^URL 必须以 http:\/\/ 或 https:\/\/ 开头/);

    const duplicate = Object.assign(
      new Error('duplicate_name (409)：an MCP server with this name already exists in this scope'),
      { code: 'duplicate_name' }
    );
    expect(ecosystemErrorText(duplicate)).toMatch(/^当前作用域已有同名 MCP 服务器/);
    expect(ecosystemErrorText(new Error('请填写自动化名称'))).toBe('请填写自动化名称');
    expect(ecosystemErrorText('')).toBe('操作失败，请稍后重试');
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

  it('labels MCP runtime, health and plugin errors in Chinese', () => {
    expect(mcpRuntimeStatusLabel('running')).toBe('运行中');
    expect(mcpRuntimeStatusLabel('stopped')).toBe('已停止');
    expect(mcpRuntimeStatusLabel('exited')).toBe('已退出');
    expect(mcpRuntimeStatusLabel('failed')).toBe('启动失败');
    expect(mcpRuntimeStatusLabel('unknown')).toBe('未启动');
    expect(mcpRuntimeStatusTone('running')).toBe('ok');
    expect(mcpRuntimeStatusTone('failed')).toBe('fail');
    expect(mcpRuntimeStatusTone('unknown')).toBe('muted');
    expect(isMcpRunning({ serverId: 'mcp-1', status: 'running' })).toBe(true);
    expect(isMcpRunning({ serverId: 'mcp-1', status: 'stopped' })).toBe(false);
    expect(isMcpRunning(undefined)).toBe(false);
    expect(mcpRuntimeDetail({ serverId: 'mcp-1', status: 'running', pid: 99 })).toBe('PID 99');
    expect(mcpRuntimeDetail({ serverId: 'mcp-1', status: 'failed', error: 'boom' })).toBe(
      '启动失败：boom'
    );
    expect(mcpRuntimeDetail({ serverId: 'mcp-1', status: 'exited', exitCode: 3 })).toContain(
      '退出码 3'
    );
    expect(mcpHealthText({ healthy: true, ok: true, transport: 'stdio' })).toBe('进程运行正常');
    expect(mcpHealthText({ healthy: true, ok: true, transport: 'http', statusCode: 200 })).toBe(
      '连接正常（HTTP 200）'
    );
    expect(mcpHealthText({ healthy: false, errorCode: 'non_loopback' })).toContain(
      '仅支持探测本机回环地址'
    );
    expect(mcpHealthText({ healthy: false, errorCode: 'not_running' })).toContain('进程未运行');
    expect(
      ecosystemErrorText(Object.assign(new Error('spawn_failed'), { code: 'spawn_failed' }))
    ).toContain('无法启动 MCP 服务器');
    expect(
      ecosystemErrorText(Object.assign(new Error('server_running'), { code: 'server_running' }))
    ).toContain('请先停止再删除');
    expect(
      ecosystemErrorText(Object.assign(new Error('invalid_manifest'), { code: 'invalid_manifest' }))
    ).toContain('插件清单');
    expect(
      ecosystemErrorText(Object.assign(new Error('rate_limited'), { code: 'rate_limited' }))
    ).toContain('GitHub API 触发限流');
    expect(
      ecosystemErrorText(Object.assign(new Error('bad_matrix'), { code: 'bad_matrix' }))
    ).toContain('能力矩阵');
  });

  it('parses radar markdown links and capability tones safely', () => {
    expect(
      radarInlineParts('新 Release：[v1.2](https://github.com/a/b/releases/tag/v1.2) 完成')
    ).toEqual([
      { text: '新 Release：' },
      { text: 'v1.2', href: 'https://github.com/a/b/releases/tag/v1.2' },
      { text: ' 完成' }
    ]);
    expect(radarInlineParts('裸链接 https://github.com/a/b/issues/1')).toEqual([
      { text: '裸链接 ' },
      { text: 'https://github.com/a/b/issues/1', href: 'https://github.com/a/b/issues/1' }
    ]);
    expect(radarInlineParts('javascript:alert(1) 与 [x](javascript:alert(1))')).toEqual([
      { text: 'javascript:alert(1) 与 [x](javascript:alert(1))' }
    ]);
    expect(radarInlineParts('')).toEqual([]);
    expect(radarCapabilityTone('yes')).toBe('ok');
    expect(radarCapabilityTone('partial')).toBe('accent');
    expect(radarCapabilityTone('no')).toBe('fail');
    expect(radarCapabilityTone('unknown')).toBe('muted');
  });
});
