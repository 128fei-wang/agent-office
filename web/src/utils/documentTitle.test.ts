import { describe, expect, it } from 'vitest';
import { APP_DOCUMENT_TITLE, formatDocumentTitle } from './documentTitle';

describe('formatDocumentTitle', () => {
  it('无待处理且未运行时仅返回应用标题', () => {
    expect(formatDocumentTitle({})).toBe('Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: 0, running: false })).toBe('Agent Office');
    expect(APP_DOCUMENT_TITLE).toBe('Agent Office');
  });

  it('仅待处理时显示待处理数', () => {
    expect(formatDocumentTitle({ pendingNeedsYou: 3 })).toBe('待处理 3 · Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: 1, running: false })).toBe(
      '待处理 1 · Agent Office'
    );
  });

  it('仅运行时显示运行中', () => {
    expect(formatDocumentTitle({ running: true })).toBe('运行中 · Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: 0, running: true })).toBe(
      '运行中 · Agent Office'
    );
  });

  it('同时运行中与有待处理时组合显示', () => {
    expect(formatDocumentTitle({ pendingNeedsYou: 2, running: true })).toBe(
      '运行中 · 待处理 2 · Agent Office'
    );
  });

  it('appTitle 覆盖默认标题，空白时回退默认', () => {
    expect(formatDocumentTitle({ appTitle: '自定义标题' })).toBe('自定义标题');
    expect(formatDocumentTitle({ pendingNeedsYou: 2, running: true, appTitle: ' 自定义 ' })).toBe(
      '运行中 · 待处理 2 · 自定义'
    );
    expect(formatDocumentTitle({ appTitle: '   ' })).toBe('Agent Office');
    expect(formatDocumentTitle({ appTitle: '' })).toBe('Agent Office');
  });

  it('非法与负数 pending 视为 0，小数向下取整', () => {
    expect(formatDocumentTitle({ pendingNeedsYou: -1 })).toBe('Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: Number.NaN })).toBe('Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: Number.POSITIVE_INFINITY })).toBe('Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: undefined })).toBe('Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: 2.9 })).toBe('待处理 2 · Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: 0.5 })).toBe('Agent Office');
    expect(formatDocumentTitle({ pendingNeedsYou: 0.5, running: true })).toBe(
      '运行中 · Agent Office'
    );
  });

  it('running 仅 true 才算运行中', () => {
    expect(formatDocumentTitle({ running: false, pendingNeedsYou: 4 })).toBe(
      '待处理 4 · Agent Office'
    );
    expect(formatDocumentTitle({ running: undefined })).toBe('Agent Office');
    expect(formatDocumentTitle({ running: 'true' as never })).toBe('Agent Office');
    expect(formatDocumentTitle({ running: 1 as never })).toBe('Agent Office');
  });

  it('不修改入参', () => {
    const input = { pendingNeedsYou: 5, running: true, appTitle: ' Agent Office ' };
    const snapshot = { ...input };
    formatDocumentTitle(input);
    expect(input).toEqual(snapshot);
  });
});
