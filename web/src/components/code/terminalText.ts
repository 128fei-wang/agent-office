export interface TerminalSize {
  cols: number;
  rows: number;
}

const MAX_CLIENT_OUTPUT = 240_000;

export function stripAnsi(value: string): string {
  if (!value) return '';
  let output = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x1b) {
      const next = value.charCodeAt(index + 1);
      if (next === 0x5d) {
        let cursor = index + 2;
        while (cursor < value.length) {
          const current = value.charCodeAt(cursor);
          if (current === 0x07) break;
          if (current === 0x1b && value.charCodeAt(cursor + 1) === 0x5c) {
            cursor += 1;
            break;
          }
          cursor += 1;
        }
        index = cursor;
        continue;
      }
      if (next === 0x5b) {
        let cursor = index + 2;
        while (cursor < value.length) {
          const current = value.charCodeAt(cursor);
          if (current >= 0x40 && current <= 0x7e) break;
          cursor += 1;
        }
        index = cursor;
        continue;
      }
      index += 1;
      continue;
    }
    if (code === 0x0d) {
      if (value.charCodeAt(index + 1) !== 0x0a) output += '\n';
      continue;
    }
    if (code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f)) {
      output += value[index];
    }
  }
  return output;
}

export function decodeTerminalData(value: string): string {
  if (!value) return '';
  try {
    const binary = window.atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    if (typeof TextDecoder !== 'undefined') {
      return stripAnsi(new TextDecoder('utf-8').decode(bytes));
    }
    return stripAnsi(binary);
  } catch {
    return stripAnsi(value);
  }
}

export function appendTerminalOutput(current: string, incoming: string): string {
  if (!incoming) return current;
  const next = current + incoming;
  return next.length > MAX_CLIENT_OUTPUT ? next.slice(next.length - MAX_CLIENT_OUTPUT) : next;
}

export function calculateTerminalSize(width: number, height: number): TerminalSize {
  const safeWidth = Number.isFinite(width) ? width : 0;
  const safeHeight = Number.isFinite(height) ? height : 0;
  return {
    cols: Math.max(20, Math.min(240, Math.floor(safeWidth / 8) || 100)),
    rows: Math.max(5, Math.min(100, Math.floor(safeHeight / 20) || 30))
  };
}

function readErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const record = error as Record<string, unknown>;
  const direct = typeof record.code === 'string' ? record.code.trim().toLowerCase() : '';
  if (direct) return direct;
  const message = typeof record.message === 'string' ? record.message : '';
  const matched = message.match(/^([a-z][a-z0-9_]+)\s*\(\d+\)/i);
  return matched ? matched[1].toLowerCase() : '';
}

const ERROR_MESSAGES: Record<string, string> = {
  terminal_unsupported: '当前宿主不支持交互式终端。',
  terminal_not_started: '终端尚未启动。',
  terminal_not_found: '终端会话不存在或已失效，请重新启动终端。',
  terminal_stopped: '终端已停止，请重新启动终端。',
  terminal_exited: '终端进程已退出，请重新启动终端。',
  terminal_lost: '终端宿主已退出，无法继续连接。请重新启动终端。',
  stop_unconfirmed: '停止未能确认，终端可能仍在运行，请重试。',
  daemon_unavailable: '会话宿主暂时不可用，请重试。',
  timeout: '会话宿主响应超时，请重试。',
  worktree_missing: '当前 code run 的 worktree 不存在。',
  path_outside_worktree: '文件路径越出了当前 worktree。',
  symlink_not_writable: '符号链接不可写入。',
  binary_file: '二进制文件不可编辑。',
  binary_content: '二进制内容不可保存。',
  content_too_large: '文件内容超过 1 MB 限制。',
  bad_input: '终端输入不能为空。',
  input_too_large: '终端输入超过单次大小限制。',
  terminal_write_failed: '终端当前不可写入。'
};

export function terminalErrorMessage(error: unknown): string {
  const code = readErrorCode(error);
  if (code && ERROR_MESSAGES[code]) return ERROR_MESSAGES[code];
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message.trim();
    }
  }
  if (typeof error === 'string' && error.trim()) return error.trim();
  return '操作失败，请重试。';
}

export function terminalErrorCode(error: unknown): string {
  return readErrorCode(error);
}
