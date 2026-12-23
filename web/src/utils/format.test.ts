import { describe, expect, it } from 'vitest';
import {
  NETWORK_UNREACHABLE_MESSAGE,
  createRequestId,
  errorMessage,
  excerpt,
  formatBytes,
  isNetworkErrorMessage,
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

  it('detects network error messages case-insensitively', () => {
    expect(isNetworkErrorMessage('Failed to fetch')).toBe(true);
    expect(isNetworkErrorMessage('TypeError: failed to fetch')).toBe(true);
    expect(isNetworkErrorMessage('Load failed')).toBe(true);
    expect(isNetworkErrorMessage('NetworkError when attempting to fetch resource.')).toBe(true);
    expect(isNetworkErrorMessage('Network request failed')).toBe(true);
    expect(isNetworkErrorMessage('net::ERR_CONNECTION_REFUSED')).toBe(true);
    expect(isNetworkErrorMessage('ERR_NETWORK')).toBe(true);
    expect(isNetworkErrorMessage('net::ERR_INTERNET_DISCONNECTED')).toBe(true);
    expect(isNetworkErrorMessage('fetch failed')).toBe(true);
    expect(isNetworkErrorMessage('操作失败，请重试')).toBe(false);
    expect(isNetworkErrorMessage('')).toBe(false);
    expect(isNetworkErrorMessage(undefined)).toBe(false);
  });

  it('normalizes network errors to Chinese while keeping other error text', () => {
    expect(errorMessage(new TypeError('Failed to fetch'))).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(errorMessage(new Error('Load failed'))).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(errorMessage('Failed to fetch')).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(errorMessage(new Error('服务器返回了错误'))).toBe('服务器返回了错误');
    expect(errorMessage('boom')).toBe('boom');
    expect(errorMessage('')).toBe('未知错误');
    expect(errorMessage(null)).toBe('未知错误');
  });
});
