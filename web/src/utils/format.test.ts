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
    expect(statusLabel('superseded')).toBe('已被取代');
    expect(statusLabel('delivering')).toBe('投递中');
    expect(statusLabel('queued')).toBe('排队中');
    expect(statusLabel('pending')).toBe('等待中');
    expect(statusLabel('max_reached')).toBe('已达上限');
    expect(statusLabel(' Superseded ')).toBe('已被取代');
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
