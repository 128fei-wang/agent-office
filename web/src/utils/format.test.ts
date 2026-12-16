import { describe, expect, it } from 'vitest';
import {
  createRequestId,
  excerpt,
  formatBytes,
  normalizePermissionMode,
  permissionLabel,
  statusLabel
} from './format';

describe('format helpers', () => {
  it('maps status and permission labels', () => {
    expect(statusLabel('review')).toBe('待验收');
    expect(statusLabel('custom')).toBe('custom');
    expect(permissionLabel('full')).toBe('Full access');
    expect(normalizePermissionMode('unknown')).toBe('auto-edits');
  });

  it('formats bytes and truncates excerpts', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0K');
    expect(excerpt('  a   b  ', 3)).toBe('a b');
    expect(excerpt('abcdef', 3)).toBe('abc…');
  });

  it('creates prefixed request ids', () => {
    expect(createRequestId('test').startsWith('test-')).toBe(true);
  });
});
