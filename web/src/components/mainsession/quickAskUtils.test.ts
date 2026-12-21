import { describe, expect, it } from 'vitest';
import {
  contextSourceLabel,
  formatCostUsd,
  formatDurationMs,
  formatTokens,
  formatUsagePercent,
  quickAskErrorMessage,
  validateQuestion
} from './quickAskUtils';

describe('quickAskUtils', () => {
  it('formats token counts across boundaries', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1000)).toBe('1k');
    expect(formatTokens(1200)).toBe('1.2k');
    expect(formatTokens(12345)).toBe('12.3k');
    expect(formatTokens(16000)).toBe('16k');
    expect(formatTokens(Number.NaN)).toBe('0');
    expect(formatTokens(-5)).toBe('0');
  });

  it('formats cost, duration, percent and source labels', () => {
    expect(formatCostUsd(0.08)).toBe('$0.08');
    expect(formatCostUsd(0)).toBe('$0.00');
    expect(formatCostUsd(undefined)).toBe('');
    expect(formatCostUsd(Number.NaN)).toBe('');
    expect(formatDurationMs(1234)).toBe('1234ms');
    expect(formatDurationMs(undefined)).toBe('');
    expect(formatUsagePercent(0.769)).toBe('76.9%');
    expect(formatUsagePercent(0.5)).toBe('50%');
    expect(formatUsagePercent(1)).toBe('100%');
    expect(contextSourceLabel('estimate')).toBe('估算');
    expect(contextSourceLabel('provider')).toBe('最近一轮');
  });

  it('maps errors to Chinese fallbacks', () => {
    expect(quickAskErrorMessage(new Error('network unavailable'), '快问快答失败，请重试')).toBe(
      '快问快答失败，请重试'
    );
    expect(quickAskErrorMessage({ code: 'provider_not_configured' }, '快问快答失败，请重试')).toBe(
      '尚未配置可用的 Provider，请先在设置中配置 API Key'
    );
    expect(
      quickAskErrorMessage(
        Object.assign(new Error('session_not_found (404)：missing'), {
          code: 'session_not_found'
        }),
        '快问快答失败，请重试'
      )
    ).toBe('会话不存在或已被删除');
    expect(
      quickAskErrorMessage({ code: 'timeout', message: 'timeout' }, '快问快答失败，请重试')
    ).toBe('请求超时，请重试');
    expect(
      quickAskErrorMessage(
        new Error('provider_not_configured (409)：尚未配置可用的 Provider'),
        '快问快答失败，请重试'
      )
    ).toBe('尚未配置可用的 Provider');
    expect(quickAskErrorMessage(new Error('连接超时'), '快问快答失败，请重试')).toBe('连接超时');
    expect(quickAskErrorMessage(null, '')).toBe('快问快答失败，请重试');
  });

  it('validates questions', () => {
    expect(validateQuestion('')).toBe('请输入问题');
    expect(validateQuestion('   \n ')).toBe('请输入问题');
    expect(validateQuestion(undefined)).toBe('请输入问题');
    expect(validateQuestion('现在进展如何？')).toBe('');
    expect(validateQuestion('a'.repeat(2000))).toBe('');
    expect(validateQuestion('a'.repeat(2001))).toBe('问题不能超过 2000 字');
  });
});
