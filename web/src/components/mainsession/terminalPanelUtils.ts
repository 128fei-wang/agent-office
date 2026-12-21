import type {
  AgentSessionCommand,
  AgentSessionConfigError,
  TerminalDescriptor,
  TerminalReadChunk
} from '../../api/types';
import { terminalErrorCode, terminalErrorMessage } from '../code/terminalText';

export { terminalErrorCode, terminalErrorMessage };

export type TerminalPhase =
  | 'loading'
  | 'idle'
  | 'starting'
  | 'running'
  | 'reconnecting'
  | 'disconnected'
  | 'stopping'
  | 'stopped'
  | 'error';

export type TerminalPhaseTone = 'success' | 'active' | 'warning' | 'danger' | 'muted';

export interface NormalizedCommandsResponse {
  source: string;
  configFile: string;
  commands: AgentSessionCommand[];
  errors: AgentSessionConfigError[];
  errorMessage: string;
}

const PHASE_LABELS: Record<TerminalPhase, string> = {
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

const PHASE_TONES: Record<TerminalPhase, TerminalPhaseTone> = {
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

const TERMINAL_ERROR_MESSAGES: Record<string, string> = {
  terminal_unsupported: '当前环境不支持交互式终端',
  terminal_not_started: '终端尚未启动',
  terminal_not_found: '终端不存在或已关闭',
  terminal_lost: '终端连接已丢失，请重连',
  terminal_stopped: '终端已停止',
  terminal_exited: '终端进程已退出',
  session_archived: '会话已归档，取消归档后才能操作终端',
  workspace_required: '当前会话未关联工作区',
  workspace_missing: '工作区目录不存在',
  bad_op: '不支持的终端操作'
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function normalizeCommand(value: unknown, index: number): AgentSessionCommand | null {
  if (typeof value === 'string') {
    const command = value.trim();
    if (!command) return null;
    return {
      id: `command-${index + 1}`,
      label: command,
      command
    };
  }
  if (!isRecord(value)) return null;

  const command = readText(value.command);
  if (!command) return null;
  const id = readText(value.id) || `command-${index + 1}`;
  const label = readText(value.label) || commandButtonLabel({ id, command });
  return { id, label, command };
}

function normalizeConfigError(value: unknown): AgentSessionConfigError | null {
  if (typeof value === 'string') {
    const message = value.trim();
    return message ? { message } : null;
  }
  if (!isRecord(value)) return null;

  const code = readText(value.code);
  const message = readText(value.message) || readText(value.error);
  if (!code && !message) return null;
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {})
  };
}

export function normalizeCommandsResponse(raw: unknown): NormalizedCommandsResponse {
  const record = isRecord(raw) ? raw : {};
  const commands = Array.isArray(record.commands)
    ? record.commands
        .map((item, index) => normalizeCommand(item, index))
        .filter((item): item is AgentSessionCommand => item !== null)
    : [];
  const errors = Array.isArray(record.errors)
    ? record.errors
        .map((item) => normalizeConfigError(item))
        .filter((item): item is AgentSessionConfigError => item !== null)
    : [];

  return {
    source: readText(record.source),
    configFile: readText(record.configFile),
    commands,
    errors,
    errorMessage: readText(record.errorMessage)
  };
}

export function commandButtonLabel(
  command:
    Partial<Pick<AgentSessionCommand, 'id' | 'label' | 'command'>> | string | null | undefined
): string {
  if (typeof command === 'string') return command.trim() || '运行命令';
  if (!isRecord(command)) return '运行命令';

  const label = readText(command.label);
  if (label) return label;
  const id = readText(command.id);
  if (id === 'test') return '运行测试';
  if (id === 'run') return '运行项目';
  return readText(command.command) || '运行命令';
}

export function validateTerminalInput(text: unknown): string {
  const value = typeof text === 'string' ? text : '';
  return value.trim() ? '' : '终端输入不能为空';
}

export function terminalPhaseLabel(phase: TerminalPhase): string {
  return PHASE_LABELS[phase] || PHASE_LABELS.error;
}

export function phaseTone(phase: TerminalPhase): TerminalPhaseTone {
  return PHASE_TONES[phase] || 'muted';
}

function readErrorMessage(error: unknown, seen: Set<unknown>): string {
  if (typeof error === 'string') return error.trim();
  if (!isRecord(error) || seen.has(error)) return '';
  seen.add(error);

  for (const key of ['message', 'errorMessage', 'error', 'details']) {
    const value = error[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (isRecord(value)) {
      const nested = readErrorMessage(value, seen);
      if (nested) return nested;
    }
  }
  if (Array.isArray(error.errors)) {
    for (const item of error.errors) {
      const message = readErrorMessage(item, seen);
      if (message) return message;
    }
  }
  if (isRecord(error.payload)) {
    return readErrorMessage(error.payload, seen);
  }
  return '';
}

export function formatTerminalError(
  errOrResponse: unknown,
  fallback = '终端操作失败，请重试'
): string {
  const directCode = terminalErrorCode(errOrResponse);
  if (directCode && TERMINAL_ERROR_MESSAGES[directCode]) {
    return TERMINAL_ERROR_MESSAGES[directCode];
  }

  if (isRecord(errOrResponse)) {
    for (const key of ['error', 'payload']) {
      const code = terminalErrorCode(errOrResponse[key]);
      if (code && TERMINAL_ERROR_MESSAGES[code]) {
        return TERMINAL_ERROR_MESSAGES[code];
      }
    }
  }

  const message = readErrorMessage(errOrResponse, new Set<unknown>());
  if (message) return message;
  return fallback.trim() || '终端操作失败，请重试';
}

export function composeCommandInput(command: string): string {
  return `${command}\n`;
}

export function isTerminalAlive(
  terminalDescriptorOrChunk:
    TerminalDescriptor | TerminalReadChunk | Partial<TerminalDescriptor> | null | undefined
): boolean {
  if (!isRecord(terminalDescriptorOrChunk)) return false;
  if (typeof terminalDescriptorOrChunk.alive === 'boolean') {
    return terminalDescriptorOrChunk.alive;
  }
  const status = readText(terminalDescriptorOrChunk.status).toLowerCase();
  return status === 'alive' || status === 'running' || status === 'active' || status === 'attached';
}
