import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isWorkspaceView,
  loadViewPreference,
  saveViewPreference,
  VIEW_STORAGE_KEY,
  WORKSPACE_VIEWS
} from './viewPreference';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('viewPreference', () => {
  it('暴露六个视图与存储键', () => {
    expect(VIEW_STORAGE_KEY).toBe('agent-office.workspace.view.v1');
    expect(WORKSPACE_VIEWS).toEqual([
      'main',
      'worktrees',
      'bots',
      'timeline',
      'workflows',
      'ecosystem'
    ]);
  });

  it('isWorkspaceView 识别合法视图并拒绝非法值', () => {
    for (const view of WORKSPACE_VIEWS) {
      expect(isWorkspaceView(view)).toBe(true);
    }
    for (const value of [null, undefined, '', ' main', 'main ', 'settings', 1, {}, []]) {
      expect(isWorkspaceView(value)).toBe(false);
    }
  });

  it('读取合法存储值并传入存储键', () => {
    const getItem = vi.fn((_key: string) => 'workflows');
    expect(loadViewPreference({ getItem })).toBe('workflows');
    expect(getItem).toHaveBeenCalledWith(VIEW_STORAGE_KEY);
  });

  it('非法值、空存储与异常回退 main', () => {
    expect(loadViewPreference({ getItem: () => 'bogus' })).toBe('main');
    expect(loadViewPreference({ getItem: () => null })).toBe('main');
    expect(
      loadViewPreference({
        getItem: () => {
          throw new Error('storage blocked');
        }
      })
    ).toBe('main');
    expect(loadViewPreference(null)).toBe('main');
  });

  it('未传 storage 时读写 window.localStorage', () => {
    const backing = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value);
      }
    };
    vi.stubGlobal('localStorage', fakeStorage);

    saveViewPreference('timeline');
    expect(backing.get(VIEW_STORAGE_KEY)).toBe('timeline');
    expect(loadViewPreference()).toBe('timeline');
    backing.clear();
    expect(loadViewPreference()).toBe('main');
  });

  it('默认 storage 抛错时静默回退与忽略写入', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      }
    });

    expect(loadViewPreference()).toBe('main');
    expect(() => saveViewPreference('bots')).not.toThrow();
  });

  it('写入合法值，忽略异常与非法视图', () => {
    const setItem = vi.fn();
    saveViewPreference('ecosystem', { setItem });
    expect(setItem).toHaveBeenCalledWith(VIEW_STORAGE_KEY, 'ecosystem');

    saveViewPreference('ecosystem', {
      setItem: () => {
        throw new Error('quota exceeded');
      }
    });
    expect(() => saveViewPreference('bots', null)).not.toThrow();
    expect(() => saveViewPreference('invalid' as never, { setItem })).not.toThrow();
    expect(setItem).toHaveBeenCalledTimes(1);
  });
});
