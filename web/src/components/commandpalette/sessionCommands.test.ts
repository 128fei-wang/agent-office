import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionSummary } from '../../api/types';
import {
  buildSessionCommands,
  MAX_SESSION_COMMANDS,
  SESSION_COMMAND_PREFIX
} from './sessionCommands';

function makeSession(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'sess-1',
    workspaceId: 'ws-1',
    workspaceName: 'Alpha',
    title: '修复登录回跳',
    agentKind: 'claude',
    agentName: 'Claude Code',
    model: 'sonnet',
    permissionMode: 'auto-edits',
    status: 'idle',
    lastSeq: 0,
    createdAt: '2026-12-18T07:50:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides
  };
}

function makeHandlers(selectedSessionId?: string) {
  return {
    selectedSessionId,
    onSelectSession: vi.fn()
  };
}

describe('buildSessionCommands', () => {
  it('空列表或非法输入返回空数组', () => {
    const handlers = makeHandlers();

    expect(buildSessionCommands([], handlers)).toEqual([]);
    expect(buildSessionCommands(null as unknown as AgentSessionSummary[], handlers)).toEqual([]);
    expect(buildSessionCommands(undefined as unknown as AgentSessionSummary[], handlers)).toEqual(
      []
    );
    expect(buildSessionCommands('oops' as unknown as AgentSessionSummary[], handlers)).toEqual([]);
    expect(
      buildSessionCommands([makeSession()], null as unknown as { onSelectSession: () => void })
    ).toEqual([]);
  });

  it('跳过空 id 与已归档会话，并保持输入顺序', () => {
    const handlers = makeHandlers();
    const sessions = [
      makeSession({ id: 'sess-1', title: '第一个' }),
      makeSession({ id: '', title: '空 id' }),
      makeSession({ id: '   ', title: '空白 id' }),
      makeSession({ id: 'sess-archived', title: '已归档', archivedAt: '2026-12-19T00:00:00.000Z' }),
      makeSession({ id: 'sess-2', title: '第二个', archivedAt: '' }),
      makeSession({ id: 'sess-3', title: '第三个' })
    ];

    const commands = buildSessionCommands(sessions, handlers);

    expect(commands.map((command) => command.id)).toEqual([
      `${SESSION_COMMAND_PREFIX}sess-1`,
      `${SESSION_COMMAND_PREFIX}sess-2`,
      `${SESSION_COMMAND_PREFIX}sess-3`
    ]);
    expect(commands.map((command) => command.label)).toEqual(['第一个', '第二个', '第三个']);
  });

  it('最多生成 20 条会话命令', () => {
    const handlers = makeHandlers();
    const sessions = Array.from({ length: 25 }, (_, index) =>
      makeSession({ id: `sess-${index + 1}`, title: `会话 ${index + 1}` })
    );

    const commands = buildSessionCommands(sessions, handlers);

    expect(MAX_SESSION_COMMANDS).toBe(20);
    expect(commands).toHaveLength(20);
    expect(commands[0].id).toBe(`${SESSION_COMMAND_PREFIX}sess-1`);
    expect(commands[19].id).toBe(`${SESSION_COMMAND_PREFIX}sess-20`);
  });

  it('生成固定前缀、回退标题、分组与当前提示', () => {
    const handlers = makeHandlers('sess-2');
    const longTitle = '很长的标题'.repeat(20);
    const sessions = [
      makeSession({ id: 'sess-1', title: '   ' }),
      makeSession({ id: 'sess-2', title: '  当前会话  ' }),
      makeSession({ id: 'sess-3', title: longTitle })
    ];

    const commands = buildSessionCommands(sessions, handlers);

    expect(commands[0].id).toBe('session:sess-1');
    expect(commands[0].label).toBe('未命名会话');
    expect(commands[0].group).toBe('会话');
    expect('hint' in commands[0]).toBe(false);
    expect('disabled' in commands[0]).toBe(false);

    expect(commands[1].id).toBe('session:sess-2');
    expect(commands[1].label).toBe('当前会话');
    expect(commands[1].hint).toBe('当前');
    expect(commands[1].group).toBe('会话');

    expect(commands[2].label).toHaveLength(70);
    expect(commands[2].label).toBe(longTitle.slice(0, 70));
    expect('hint' in commands[2]).toBe(false);
  });

  it('keywords 过滤空白并去重，包含标题、工作区、Agent、模型、状态与默认词', () => {
    const handlers = makeHandlers();
    const sessions = [
      makeSession({
        id: 'sess-1',
        title: 'Alpha 任务',
        workspaceName: 'Alpha',
        agentName: 'Claude Code',
        agentKind: 'claude',
        model: 'sonnet',
        status: 'running'
      }),
      makeSession({
        id: 'sess-2',
        title: '',
        workspaceName: '   ',
        agentName: 'Claude Code',
        agentKind: '',
        model: undefined,
        status: 'idle'
      })
    ];

    const commands = buildSessionCommands(sessions, handlers);

    expect(commands[0].keywords).toEqual([
      'Alpha 任务',
      'Alpha',
      'Claude Code',
      'claude',
      'sonnet',
      'running',
      '会话',
      'session',
      'switch'
    ]);
    expect(commands[1].keywords).toEqual(['Claude Code', 'idle', '会话', 'session', 'switch']);
    expect(new Set(commands[0].keywords).size).toBe(commands[0].keywords!.length);
    expect(commands[0].keywords?.every((keyword) => keyword.trim().length > 0)).toBe(true);
  });

  it('run() 调用 onSelectSession 并传入对应会话 id', () => {
    const handlers = makeHandlers();
    const sessions = [makeSession({ id: ' sess-1 ' }), makeSession({ id: 'sess-2' })];

    const commands = buildSessionCommands(sessions, handlers);

    commands[0].run();
    commands[1].run();
    expect(handlers.onSelectSession).toHaveBeenCalledTimes(2);
    expect(handlers.onSelectSession).toHaveBeenNthCalledWith(1, 'sess-1');
    expect(handlers.onSelectSession).toHaveBeenNthCalledWith(2, 'sess-2');
  });

  it('不修改入参会话列表与会话对象', () => {
    const handlers = makeHandlers();
    const session = makeSession({ id: 'sess-1', title: '原始标题' });
    const sessions = Object.freeze([session]);
    const snapshot = JSON.parse(JSON.stringify(sessions));

    buildSessionCommands(sessions, handlers);

    expect(JSON.parse(JSON.stringify(sessions))).toEqual(snapshot);
    expect(sessions).toEqual([session]);
  });
});
