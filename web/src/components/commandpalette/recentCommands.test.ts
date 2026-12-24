import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandPaletteItem } from './commandItems';
import {
  applyRecentCommands,
  clearRecentCommandIds,
  loadRecentCommandIds,
  MAX_RECENT_COMMANDS,
  RECENT_COMMANDS_GROUP,
  RECENT_COMMANDS_KEY,
  recordRecentCommandId,
  saveRecentCommandIds
} from './recentCommands';

function ensureLocalStorage(): Storage {
  let existing: Storage | undefined;
  try {
    existing = window.localStorage;
  } catch {
    existing = undefined;
  }
  if (existing) return existing;

  const store = new Map<string, string>();
  const fallback: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    writable: true,
    value: fallback
  });
  return fallback;
}

function makeItem(overrides: Partial<CommandPaletteItem> & { id: string }): CommandPaletteItem {
  return {
    label: overrides.id,
    keywords: [],
    group: '导航',
    kind: 'action',
    disabled: false,
    action: { id: overrides.id, label: overrides.id, run: vi.fn() },
    ...overrides
  };
}

describe('recentCommands', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    ensureLocalStorage().clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    ensureLocalStorage().clear();
  });

  describe('recordRecentCommandId', () => {
    it('新 id 置顶并 trim', () => {
      expect(recordRecentCommandId(['a', 'b'], '  c  ')).toEqual(['c', 'a', 'b']);
    });

    it('重复 id 移到最前且不保留旧位置', () => {
      expect(recordRecentCommandId(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    });

    it('超过上限时截断到 MAX_RECENT_COMMANDS', () => {
      const ids = ['a', 'b', 'c', 'd', 'e'];
      const next = recordRecentCommandId(ids, 'f');

      expect(next).toHaveLength(MAX_RECENT_COMMANDS);
      expect(next).toEqual(['f', 'a', 'b', 'c', 'd']);
    });

    it('空白 id 返回原内容拷贝，不修改入参', () => {
      const current = [' a ', 'b'];
      const result = recordRecentCommandId(current, '   ');

      expect(result).toEqual([' a ', 'b']);
      expect(result).not.toBe(current);
      expect(current).toEqual([' a ', 'b']);
    });

    it('不修改入参数组', () => {
      const current = ['a', 'b'];
      const result = recordRecentCommandId(current, 'c');

      expect(result).toEqual(['c', 'a', 'b']);
      expect(current).toEqual(['a', 'b']);
    });
  });

  describe('applyRecentCommands', () => {
    it('按 MRU 顺序置顶并标记为最近使用分组，其余保持原相对顺序', () => {
      const items = [
        makeItem({ id: 'run-action-a', label: 'A' }),
        makeItem({ id: 'b', label: 'B' }),
        makeItem({ id: 'c', label: 'C' })
      ];

      const result = applyRecentCommands(items, ['c', 'run-action-a']);

      expect(result.map((item) => item.id)).toEqual(['c', 'run-action-a', 'b']);
      expect(result.map((item) => item.group)).toEqual([
        RECENT_COMMANDS_GROUP,
        RECENT_COMMANDS_GROUP,
        '导航'
      ]);
      expect(result[0].label).toBe('C');
      expect(result[2].label).toBe('B');
    });

    it('原位置移除，结果中不重复出现', () => {
      const items = [makeItem({ id: 'a' }), makeItem({ id: 'b' }), makeItem({ id: 'c' })];

      const result = applyRecentCommands(items, ['b', 'a']);

      expect(result.map((item) => item.id)).toEqual(['b', 'a', 'c']);
      expect(result.filter((item) => item.id === 'b')).toHaveLength(1);
      expect(result.filter((item) => item.id === 'a')).toHaveLength(1);
    });

    it('disabled 项跳过，保留在原分组', () => {
      const items = [
        makeItem({ id: 'a' }),
        makeItem({ id: 'b', disabled: true }),
        makeItem({ id: 'c' })
      ];

      const result = applyRecentCommands(items, ['b', 'c']);

      expect(result.map((item) => item.id)).toEqual(['c', 'a', 'b']);
      expect(result.map((item) => item.group)).toEqual([RECENT_COMMANDS_GROUP, '导航', '导航']);
      expect(result[2].disabled).toBe(true);
    });

    it('run 项同名 id 不会被当作 action 提升', () => {
      const items = [
        makeItem({ id: 'run:x', kind: 'run', runId: 'x', action: undefined }),
        makeItem({ id: 'a' })
      ];

      const result = applyRecentCommands(items, ['run:x']);

      expect(result.map((item) => item.id)).toEqual(['run:x', 'a']);
      expect(result.map((item) => item.group)).toEqual(['导航', '导航']);
      expect(result[0].kind).toBe('run');
    });

    it('未知 id 忽略', () => {
      const items = [makeItem({ id: 'a' }), makeItem({ id: 'b' })];

      const result = applyRecentCommands(items, ['missing', 'b']);

      expect(result.map((item) => item.id)).toEqual(['b', 'a']);
    });

    it('空 recentIds 或空 items 返回内容等价的新数组', () => {
      const items = [makeItem({ id: 'a' }), makeItem({ id: 'b' })];
      const emptyResult = applyRecentCommands(items, []);
      expect(emptyResult).toEqual(items);
      expect(emptyResult).not.toBe(items);
      expect(emptyResult[0]).toBe(items[0]);

      const itemsEmpty = applyRecentCommands([], ['a']);
      expect(itemsEmpty).toEqual([]);
    });

    it('不修改入参数组与对象', () => {
      const first = makeItem({ id: 'a', group: '操作' });
      const second = makeItem({ id: 'b', group: '导航' });
      const items = [first, second];
      const snapshot = items.map((item) => ({ ...item }));

      const result = applyRecentCommands(items, ['b']);

      expect(result).not.toBe(items);
      expect(items).toEqual(snapshot);
      expect(first.group).toBe('操作');
      expect(second.group).toBe('导航');
      expect(result[0]).not.toBe(second);
      expect(result[0].group).toBe(RECENT_COMMANDS_GROUP);
    });
  });

  describe('loadRecentCommandIds', () => {
    it('无存储时返回空数组', () => {
      expect(loadRecentCommandIds()).toEqual([]);
    });

    it('非法 JSON 与非数组返回空数组', () => {
      window.localStorage.setItem(RECENT_COMMANDS_KEY, '{broken');
      expect(loadRecentCommandIds()).toEqual([]);

      for (const raw of ['{}', '"a"', '42', 'null', 'true']) {
        window.localStorage.setItem(RECENT_COMMANDS_KEY, raw);
        expect(loadRecentCommandIds()).toEqual([]);
      }
    });

    it('过滤非字符串、trim、去空、去重并截断', () => {
      window.localStorage.setItem(
        RECENT_COMMANDS_KEY,
        JSON.stringify([1, null, '  a  ', '', '   ', 'a', 'b', 'c', 'd', 'e', 'f', { id: 'x' }])
      );

      expect(loadRecentCommandIds()).toEqual(['a', 'b', 'c', 'd', 'e']);
    });

    it('localStorage 读取抛错时返回空数组', () => {
      ensureLocalStorage();
      vi.stubGlobal('localStorage', {
        getItem: () => {
          throw new Error('denied');
        }
      });

      expect(loadRecentCommandIds()).toEqual([]);
    });
  });

  describe('saveRecentCommandIds', () => {
    it('将 id 数组写入 JSON', () => {
      saveRecentCommandIds(['a', 'b']);

      expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBe(JSON.stringify(['a', 'b']));
    });

    it('setItem 抛错时静默失败', () => {
      ensureLocalStorage();
      vi.stubGlobal('localStorage', {
        setItem: () => {
          throw new Error('quota exceeded');
        }
      });

      expect(() => saveRecentCommandIds(['a'])).not.toThrow();
    });
  });

  describe('clearRecentCommandIds', () => {
    it('移除 RECENT_COMMANDS_KEY，之后读取为空数组', () => {
      saveRecentCommandIds(['a']);
      expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).not.toBeNull();

      clearRecentCommandIds();

      expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBeNull();
      expect(loadRecentCommandIds()).toEqual([]);
    });

    it('键不存在时调用不抛错', () => {
      expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBeNull();

      expect(() => clearRecentCommandIds()).not.toThrow();
    });

    it('removeItem 抛错时静默失败', () => {
      ensureLocalStorage();
      vi.stubGlobal('localStorage', {
        removeItem: () => {
          throw new Error('denied');
        }
      });

      expect(() => clearRecentCommandIds()).not.toThrow();
    });
  });
});
