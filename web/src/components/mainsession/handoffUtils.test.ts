import { describe, expect, it } from 'vitest';
import {
  BUDGET_RANGE_ERROR,
  DEFAULT_HANDOFF_BUDGET,
  MAX_HANDOFF_BUDGET,
  MIN_HANDOFF_BUDGET,
  NEW_SESSION_TITLE_MAX_LENGTH,
  buildNewSessionTitle,
  formatHandoffCounts,
  formatIncludedOmitted,
  formatTokenUsage,
  parseBudget,
  validateBudget
} from './handoffUtils';

describe('handoffUtils', () => {
  describe('budget validation', () => {
    it('默认与边界常量符合契约', () => {
      expect(DEFAULT_HANDOFF_BUDGET).toBe(16000);
      expect(MIN_HANDOFF_BUDGET).toBe(1024);
      expect(MAX_HANDOFF_BUDGET).toBe(64000);
      expect(BUDGET_RANGE_ERROR).toBe('预算需在 1024–64000 之间');
    });

    it('校验整数边界 1023/1024/64000/64001', () => {
      expect(validateBudget(1023)).toBe(false);
      expect(validateBudget(1024)).toBe(true);
      expect(validateBudget(16000)).toBe(true);
      expect(validateBudget(64000)).toBe(true);
      expect(validateBudget(64001)).toBe(false);

      expect(parseBudget(1023)).toBeNull();
      expect(parseBudget(1024)).toBe(1024);
      expect(parseBudget(64000)).toBe(64000);
      expect(parseBudget(64001)).toBeNull();
    });

    it('校验数字字符串并拒绝非数字/小数/非有限值', () => {
      expect(validateBudget('1024')).toBe(true);
      expect(validateBudget('  16000  ')).toBe(true);
      expect(validateBudget('64000')).toBe(true);
      expect(parseBudget('16000')).toBe(16000);

      expect(validateBudget('1023')).toBe(false);
      expect(validateBudget('64001')).toBe(false);
      expect(validateBudget('abc')).toBe(false);
      expect(validateBudget('')).toBe(false);
      expect(validateBudget('   ')).toBe(false);
      expect(validateBudget('16000.5')).toBe(false);
      expect(validateBudget('1e4')).toBe(false);
      expect(validateBudget('0x400')).toBe(false);
      expect(validateBudget('-1024')).toBe(false);
      expect(validateBudget('16000abc')).toBe(false);

      expect(validateBudget(1024.5)).toBe(false);
      expect(validateBudget(Number.NaN)).toBe(false);
      expect(validateBudget(Number.POSITIVE_INFINITY)).toBe(false);
      expect(validateBudget(Number.NEGATIVE_INFINITY)).toBe(false);
      expect(validateBudget(null)).toBe(false);
      expect(validateBudget(undefined)).toBe(false);
      expect(validateBudget({})).toBe(false);
      expect(validateBudget([])).toBe(false);
      expect(validateBudget(true)).toBe(false);

      expect(parseBudget('1023')).toBeNull();
      expect(parseBudget('abc')).toBeNull();
      expect(parseBudget('')).toBeNull();
      expect(parseBudget(null)).toBeNull();
      expect(parseBudget(undefined)).toBeNull();
      expect(parseBudget(1024.5)).toBeNull();
      expect(parseBudget(Number.NaN)).toBeNull();
    });
  });

  describe('buildNewSessionTitle', () => {
    it('在原标题后追加「 · 续」', () => {
      expect(buildNewSessionTitle('修复登录问题')).toBe('修复登录问题 · 续');
      expect(buildNewSessionTitle('  修复登录问题  ')).toBe('修复登录问题 · 续');
      expect(buildNewSessionTitle('a'.repeat(NEW_SESSION_TITLE_MAX_LENGTH))).toBe(
        `${'a'.repeat(100)} · 续`
      );
    });

    it('空标题与缺失标题兜底为「新会话 · 续」', () => {
      expect(buildNewSessionTitle('')).toBe('新会话 · 续');
      expect(buildNewSessionTitle('   ')).toBe('新会话 · 续');
      expect(buildNewSessionTitle(undefined)).toBe('新会话 · 续');
      expect(buildNewSessionTitle(null)).toBe('新会话 · 续');
    });

    it('超长标题按 100 字符截断后再追加后缀', () => {
      const longTitle = '标'.repeat(150);
      const result = buildNewSessionTitle(longTitle);
      expect(result).toBe(`${'标'.repeat(100)} · 续`);
      expect(result.startsWith('标'.repeat(100))).toBe(true);
      expect(result.endsWith('标'.repeat(50))).toBe(false);
      expect(result.length).toBe(100 + ' · 续'.length);
    });
  });

  describe('format helpers', () => {
    it('格式化估算 tokens / 预算', () => {
      expect(formatTokenUsage(1234, 16000)).toBe('估算 1234 / 16000 tokens');
    });

    it('格式化 included 与 omitted 计数', () => {
      const included = { userMessages: 3, assistantMessages: 2, toolResults: 1 };
      const omitted = { userMessages: 4, assistantMessages: 5, toolResults: 6 };

      expect(formatHandoffCounts(included)).toBe('用户消息 3 · 助手消息 2 · 工具结果 1');
      expect(formatIncludedOmitted(included, omitted)).toBe(
        '已包含 用户消息 3 · 助手消息 2 · 工具结果 1；已省略 用户消息 4 · 助手消息 5 · 工具结果 6'
      );
      expect(formatIncludedOmitted({ included, omitted })).toBe(
        '已包含 用户消息 3 · 助手消息 2 · 工具结果 1；已省略 用户消息 4 · 助手消息 5 · 工具结果 6'
      );
    });
  });
});
