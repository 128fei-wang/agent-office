import { describe, expect, it } from 'vitest';
import {
  commandButtonLabel,
  composeCommandInput,
  formatTerminalError,
  isTerminalAlive,
  normalizeCommandsResponse,
  phaseTone,
  terminalErrorCode,
  terminalErrorMessage,
  terminalPhaseLabel,
  validateTerminalInput,
  type TerminalPhase
} from './terminalPanelUtils';

describe('normalizeCommandsResponse', () => {
  it('容错处理缺失字段与非数组集合', () => {
    expect(normalizeCommandsResponse(null)).toEqual({
      source: '',
      configFile: '',
      commands: [],
      errors: [],
      errorMessage: ''
    });
    expect(
      normalizeCommandsResponse({
        source: 42,
        configFile: ' orca.yaml ',
        commands: 'bad',
        errors: {},
        errorMessage: ' 配置错误 '
      })
    ).toEqual({
      source: '42',
      configFile: 'orca.yaml',
      commands: [],
      errors: [],
      errorMessage: '配置错误'
    });
  });

  it('过滤无效命令并补齐缺省 id / label，同时归一化配置错误', () => {
    const normalized = normalizeCommandsResponse({
      source: 'orca.yaml',
      configFile: 'orca.yaml',
      commands: [
        { id: 'test', label: '运行测试', command: ' pnpm test ' },
        { id: '', label: '', command: 'pnpm run dev' },
        { id: 'empty', label: '空命令', command: '   ' },
        'echo string-command'
      ],
      errors: [
        { code: 'bad_config_type', message: 'testCommand 必须是字符串' },
        '未知字段 unknownThing',
        { code: '', message: '' }
      ]
    });

    expect(normalized).toEqual({
      source: 'orca.yaml',
      configFile: 'orca.yaml',
      commands: [
        { id: 'test', label: '运行测试', command: 'pnpm test' },
        { id: 'command-2', label: 'pnpm run dev', command: 'pnpm run dev' },
        { id: 'command-4', label: 'echo string-command', command: 'echo string-command' }
      ],
      errors: [
        { code: 'bad_config_type', message: 'testCommand 必须是字符串' },
        { message: '未知字段 unknownThing' }
      ],
      errorMessage: ''
    });
  });
});

describe('终端展示辅助函数', () => {
  it('命令按钮标签优先使用 label，缺省时按 id/command 回退', () => {
    expect(commandButtonLabel({ id: 'test', label: '运行测试', command: 'pnpm test' })).toBe(
      '运行测试'
    );
    expect(commandButtonLabel({ id: 'test', label: '', command: 'pnpm test' })).toBe('运行测试');
    expect(commandButtonLabel({ id: 'run', label: '', command: 'pnpm dev' })).toBe('运行项目');
    expect(commandButtonLabel({ id: 'custom', label: '', command: 'make build' })).toBe(
      'make build'
    );
    expect(commandButtonLabel('')).toBe('运行命令');
  });

  it('拒绝空或纯空白输入', () => {
    expect(validateTerminalInput('')).toBe('终端输入不能为空');
    expect(validateTerminalInput('   \t ')).toBe('终端输入不能为空');
    expect(validateTerminalInput('echo hi')).toBe('');
  });

  it('返回完整阶段中文文案与 data-tone', () => {
    const expectedLabels: Record<TerminalPhase, string> = {
      loading: '正在检查终端',
      idle: '未启动',
      starting: '正在启动',
      running: '运行中',
      reconnecting: '正在重连',
      disconnected: '连接中断',
      stopping: '正在停止',
      stopped: '已停止',
      error: '终端不可用'
    };
    const expectedTones: Record<TerminalPhase, string> = {
      loading: 'active',
      idle: 'muted',
      starting: 'active',
      running: 'success',
      reconnecting: 'active',
      disconnected: 'warning',
      stopping: 'active',
      stopped: 'muted',
      error: 'danger'
    };

    for (const phase of Object.keys(expectedLabels) as TerminalPhase[]) {
      expect(terminalPhaseLabel(phase)).toBe(expectedLabels[phase]);
      expect(phaseTone(phase)).toBe(expectedTones[phase]);
    }
  });

  it('终端错误码映射为约定的中文文案，未知错误读取 message 或 fallback', () => {
    const cases: Array<[string, string]> = [
      ['terminal_unsupported', '当前环境不支持交互式终端'],
      ['terminal_not_started', '终端尚未启动'],
      ['terminal_not_found', '终端不存在或已关闭'],
      ['terminal_lost', '终端连接已丢失，请重连'],
      ['terminal_stopped', '终端已停止'],
      ['terminal_exited', '终端进程已退出'],
      ['session_archived', '会话已归档，取消归档后才能操作终端'],
      ['workspace_required', '当前会话未关联工作区'],
      ['workspace_missing', '工作区目录不存在'],
      ['bad_op', '不支持的终端操作']
    ];

    for (const [code, expected] of cases) {
      expect(formatTerminalError({ code, message: 'raw message' }, 'fallback')).toBe(expected);
    }
    expect(formatTerminalError(new Error('后端返回的失败信息'), 'fallback')).toBe(
      '后端返回的失败信息'
    );
    expect(formatTerminalError({ error: { message: '嵌套错误' } }, 'fallback')).toBe('嵌套错误');
    expect(formatTerminalError({ code: 'unknown_code' }, '默认失败')).toBe('默认失败');
    expect(formatTerminalError(null, '默认失败')).toBe('默认失败');
  });

  it('组合命令输入并兼容复用终端错误工具', () => {
    expect(composeCommandInput('pnpm test')).toBe('pnpm test\n');
    expect(terminalErrorCode({ code: 'terminal_lost' })).toBe('terminal_lost');
    expect(terminalErrorMessage({ code: 'terminal_write_failed' })).toContain('终端当前不可写入');
  });

  it('判断终端是否存活，兼容显式 alive 与状态推断', () => {
    expect(isTerminalAlive({ id: 'term-1', alive: true })).toBe(true);
    expect(isTerminalAlive({ id: 'term-1', alive: false })).toBe(false);
    expect(isTerminalAlive({ id: 'term-1', status: 'running' })).toBe(true);
    expect(isTerminalAlive({ id: 'term-1', status: 'stopped' })).toBe(false);
    expect(isTerminalAlive(null)).toBe(false);
  });
});
