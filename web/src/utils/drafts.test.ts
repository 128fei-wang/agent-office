import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMPOSER_DRAFTS_STORAGE_KEY,
  MAX_COMPOSER_DRAFTS,
  MAX_COMPOSER_DRAFT_TEXT_LENGTH,
  clearDraft,
  loadDraft,
  readDrafts,
  saveDraft,
  writeDrafts,
  type ComposerDraftMap,
  type DraftStorage
} from './drafts';

function makeStorage(initial: Record<string, string> = {}): DraftStorage & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    }
  };
}

describe('drafts', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (typeof window !== 'undefined') window.localStorage.clear();
  });

  it('支持草稿映射与单条草稿的 round-trip', () => {
    const drafts: ComposerDraftMap = {
      'run-1': {
        text: '第一条草稿',
        target: 'dispatch-1',
        mode: 'queue',
        priority: 'high',
        updatedAt: 100
      }
    };
    const storage = makeStorage();

    writeDrafts(drafts, storage);
    expect(readDrafts(storage)).toEqual(drafts);
    expect(loadDraft('run-1', storage)).toEqual(drafts['run-1']);
    expect(loadDraft('missing', storage)).toBeNull();

    writeDrafts(drafts);
    expect(readDrafts()).toEqual(drafts);
    expect(loadDraft('run-1')).toEqual(drafts['run-1']);
    expect(loadDraft('missing')).toBeNull();

    saveDraft('run-2', {
      text: '第二条草稿',
      target: 'coordinator',
      mode: 'interrupt',
      priority: 'urgent',
      updatedAt: 200
    });
    expect(loadDraft('run-2')).toEqual({
      text: '第二条草稿',
      target: 'coordinator',
      mode: 'interrupt',
      priority: 'urgent',
      updatedAt: 200
    });
  });

  it('损坏 JSON、非对象顶层数据与非法单条字段均安全回退', () => {
    window.localStorage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, '{broken json');
    expect(readDrafts()).toEqual({});

    for (const raw of ['[]', 'null', '42', '"text"']) {
      window.localStorage.setItem(COMPOSER_DRAFTS_STORAGE_KEY, raw);
      expect(readDrafts()).toEqual({});
      expect(loadDraft('run-1')).toBeNull();
    }

    window.localStorage.setItem(
      COMPOSER_DRAFTS_STORAGE_KEY,
      JSON.stringify({
        valid: {
          text: '保留正文',
          target: 42,
          mode: 'unknown',
          priority: 'critical',
          updatedAt: 123
        },
        trimmedTarget: {
          text: '目标会 trim',
          target: '  dispatch-2  ',
          updatedAt: 124
        },
        badText: { text: 42, updatedAt: 125 },
        blankText: { text: '   \n', updatedAt: 126 },
        badTimestamp: { text: '没有时间', updatedAt: 'later' },
        notObject: ['bad']
      })
    );

    const drafts = readDrafts();
    expect(drafts).toEqual({
      valid: { text: '保留正文', updatedAt: 123 },
      trimmedTarget: { text: '目标会 trim', target: 'dispatch-2', updatedAt: 124 }
    });
    expect(loadDraft('valid')).toEqual({ text: '保留正文', updatedAt: 123 });
    expect(loadDraft('badText')).toBeNull();
    expect(loadDraft('blankText')).toBeNull();
    expect(loadDraft('badTimestamp')).toBeNull();
  });

  it('最多保留 50 个 Run，超出时淘汰 updatedAt 最旧的条目', () => {
    const drafts: ComposerDraftMap = {};
    for (let index = 1; index <= MAX_COMPOSER_DRAFTS + 2; index += 1) {
      drafts[`run-${index}`] = {
        text: `草稿 ${index}`,
        updatedAt: index
      };
    }

    writeDrafts(drafts);
    const stored = readDrafts();
    expect(Object.keys(stored)).toHaveLength(MAX_COMPOSER_DRAFTS);
    expect(stored['run-1']).toBeUndefined();
    expect(stored['run-2']).toBeUndefined();
    expect(stored['run-3']).toEqual({ text: '草稿 3', updatedAt: 3 });
    expect(stored[`run-${MAX_COMPOSER_DRAFTS + 2}`]).toEqual({
      text: `草稿 ${MAX_COMPOSER_DRAFTS + 2}`,
      updatedAt: MAX_COMPOSER_DRAFTS + 2
    });
  });

  it('超过 20000 字符时截断，读取已有超长数据时同样截断', () => {
    const oversized = `${'a'.repeat(MAX_COMPOSER_DRAFT_TEXT_LENGTH)}尾部`;
    saveDraft('run-long', { text: oversized, updatedAt: 300 });
    expect(loadDraft('run-long')?.text).toBe('a'.repeat(MAX_COMPOSER_DRAFT_TEXT_LENGTH));

    window.localStorage.setItem(
      COMPOSER_DRAFTS_STORAGE_KEY,
      JSON.stringify({
        legacy: { text: oversized, updatedAt: 301 }
      })
    );
    expect(loadDraft('legacy')?.text).toHaveLength(MAX_COMPOSER_DRAFT_TEXT_LENGTH);
    expect(loadDraft('legacy')?.text.endsWith('尾部')).toBe(false);
  });

  it('空文本保存时清除草稿，clearDraft 幂等', () => {
    saveDraft('run-1', { text: '会被清空', updatedAt: 100 });
    expect(loadDraft('run-1')).not.toBeNull();

    saveDraft('run-1', { text: '   \n\t', updatedAt: 200 });
    expect(loadDraft('run-1')).toBeNull();

    saveDraft('run-1', { text: '再次写入', updatedAt: 300 });
    clearDraft('run-1');
    clearDraft('run-1');
    expect(loadDraft('run-1')).toBeNull();
    expect(() => clearDraft('missing')).not.toThrow();
  });

  it('storage 读取或写入抛异常时静默降级', () => {
    const throwingRead: DraftStorage = {
      getItem: () => {
        throw new Error('storage blocked');
      },
      setItem: () => {
        throw new Error('storage blocked');
      }
    };
    expect(readDrafts(throwingRead)).toEqual({});
    expect(loadDraft('run-1', throwingRead)).toBeNull();
    expect(() =>
      writeDrafts({ 'run-1': { text: '草稿', updatedAt: 1 } }, throwingRead)
    ).not.toThrow();
    expect(() => saveDraft('run-1', { text: '草稿', updatedAt: 1 }, throwingRead)).not.toThrow();
    expect(() => clearDraft('run-1', throwingRead)).not.toThrow();

    const quotaStorage: DraftStorage = {
      getItem: (key) =>
        key === COMPOSER_DRAFTS_STORAGE_KEY ? '{"run-1":{"text":"草稿","updatedAt":1}}' : null,
      setItem: () => {
        throw new Error('quota exceeded');
      }
    };
    expect(() =>
      writeDrafts({ 'run-2': { text: '草稿', updatedAt: 2 } }, quotaStorage)
    ).not.toThrow();
    expect(() => saveDraft('run-2', { text: '草稿', updatedAt: 2 }, quotaStorage)).not.toThrow();
    expect(() => clearDraft('run-1', quotaStorage)).not.toThrow();
  });

  it('没有 window 时安全空操作', () => {
    vi.stubGlobal('window', undefined);

    expect(readDrafts()).toEqual({});
    expect(loadDraft('run-1')).toBeNull();
    expect(() => writeDrafts({ 'run-1': { text: '草稿', updatedAt: 1 } })).not.toThrow();
    expect(() => saveDraft('run-1', { text: '草稿', updatedAt: 1 })).not.toThrow();
    expect(() => clearDraft('run-1')).not.toThrow();
  });
});
