import { describe, expect, it } from 'vitest';
import {
  appendTerminalOutput,
  calculateTerminalSize,
  decodeTerminalData,
  stripAnsi,
  terminalErrorCode,
  terminalErrorMessage
} from './terminalText';

describe('terminalText', () => {
  it('清理 CSI/OSC 与控制字符并规范换行', () => {
    const raw = '\u001b]0;title\u0007\u001b[1;32mOK\u001b[0m\r\nnext\u0000';
    expect(stripAnsi(raw)).toBe('OK\nnext');
  });

  it('按 UTF-8 解码 base64 终端输出', () => {
    const bytes = new Uint8Array([0x41, 0xe4, 0xb8, 0xad, 0x0a]);
    const encoded = window.btoa(String.fromCharCode(...bytes));
    expect(decodeTerminalData(encoded)).toBe('A中\n');
  });

  it('输出缓冲只保留尾部并限制终端尺寸', () => {
    const current = 'a'.repeat(239_990);
    const next = appendTerminalOutput(current, 'b'.repeat(100));
    expect(next.length).toBe(240_000);
    expect(next.endsWith('b'.repeat(100))).toBe(true);
    expect(calculateTerminalSize(0, 0)).toEqual({ cols: 100, rows: 30 });
    expect(calculateTerminalSize(2000, 5000)).toEqual({ cols: 240, rows: 100 });
  });

  it('错误码映射为可读中文并保留未知消息', () => {
    expect(terminalErrorCode({ code: 'terminal_lost' })).toBe('terminal_lost');
    expect(terminalErrorMessage({ code: 'stop_unconfirmed' })).toContain('停止未能确认');
    expect(terminalErrorMessage(new Error('自定义失败'))).toBe('自定义失败');
  });
});
