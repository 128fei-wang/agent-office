import { describe, expect, it, vi } from 'vitest';
import { buildCommandItems, filterCommandItems } from './commandItems';
import {
  buildNavigationCommands,
  themeCommandLabel,
  type NavigationHandlers
} from './navigationCommands';

function makeHandlers(themePreference = 'light') {
  return {
    onSelectView: vi.fn(),
    onOpenExternalAgents: vi.fn(),
    onOpenRemoteHosts: vi.fn(),
    onCycleTheme: vi.fn(),
    themePreference
  } satisfies NavigationHandlers;
}

function matchedIds(actions: ReturnType<typeof buildNavigationCommands>, query: string): string[] {
  return filterCommandItems(buildCommandItems([], actions), query).map((item) => item.id);
}

describe('buildNavigationCommands', () => {
  it('返回全部导航命令，id 唯一、分组为导航且 keywords 非空', () => {
    const actions = buildNavigationCommands(makeHandlers());
    const ids = actions.map((action) => action.id);

    expect(actions.length).toBeGreaterThanOrEqual(9);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([
      'view-main',
      'view-worktrees',
      'view-bots',
      'view-timeline',
      'view-workflows',
      'view-ecosystem',
      'open-external-agents',
      'open-remote-hosts',
      'cycle-theme'
    ]);
    for (const action of actions) {
      expect(action.group).toBe('导航');
      expect(action.label.trim().length).toBeGreaterThan(0);
      expect(action.label.length).toBeLessThanOrEqual(20);
      expect(Array.isArray(action.keywords)).toBe(true);
      expect(action.keywords?.length).toBeGreaterThan(0);
      expect(action.keywords?.every((keyword) => keyword.trim().length > 0)).toBe(true);
    }
  });

  it('支持中英文关键词命中对应视图与面板', () => {
    const actions = buildNavigationCommands(makeHandlers());

    expect(matchedIds(actions, '工作树')).toContain('view-worktrees');
    expect(matchedIds(actions, 'worktree')).toContain('view-worktrees');
    expect(matchedIds(actions, 'AI 同事')).toContain('view-bots');
    expect(matchedIds(actions, 'bots')).toContain('view-bots');
    expect(matchedIds(actions, '时间线')).toContain('view-timeline');
    expect(matchedIds(actions, 'timeline')).toContain('view-timeline');
    expect(matchedIds(actions, '外部')).toContain('open-external-agents');
    expect(matchedIds(actions, 'external')).toContain('open-external-agents');
    expect(matchedIds(actions, '主机')).toContain('open-remote-hosts');
    expect(matchedIds(actions, 'host')).toContain('open-remote-hosts');
    expect(matchedIds(actions, '主题')).toContain('cycle-theme');
    expect(matchedIds(actions, 'theme')).toContain('cycle-theme');
    expect(matchedIds(actions, '流程')).toContain('view-workflows');
    expect(matchedIds(actions, '生态')).toContain('view-ecosystem');
    expect(matchedIds(actions, '主会话')).toContain('view-main');
  });

  it('每条命令执行时只调用对应 handler 一次', () => {
    const handlers = makeHandlers();
    const actions = buildNavigationCommands(handlers);
    const byId = new Map(actions.map((action) => [action.id, action]));

    byId.get('view-main')?.run();
    byId.get('view-worktrees')?.run();
    byId.get('view-bots')?.run();
    byId.get('view-timeline')?.run();
    byId.get('view-workflows')?.run();
    byId.get('view-ecosystem')?.run();
    byId.get('open-external-agents')?.run();
    byId.get('open-remote-hosts')?.run();
    byId.get('cycle-theme')?.run();

    expect(handlers.onSelectView.mock.calls).toEqual([
      ['main'],
      ['worktrees'],
      ['bots'],
      ['timeline'],
      ['workflows'],
      ['ecosystem']
    ]);
    expect(handlers.onOpenExternalAgents).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenRemoteHosts).toHaveBeenCalledTimes(1);
    expect(handlers.onCycleTheme).toHaveBeenCalledTimes(1);
  });

  it('提供 onOpenShortcutsHelp 时在末尾追加键盘快捷键命令', () => {
    const onOpenShortcutsHelp = vi.fn();
    const actions = buildNavigationCommands({ ...makeHandlers(), onOpenShortcutsHelp });

    expect(actions.map((action) => action.id)).toEqual([
      'view-main',
      'view-worktrees',
      'view-bots',
      'view-timeline',
      'view-workflows',
      'view-ecosystem',
      'open-external-agents',
      'open-remote-hosts',
      'cycle-theme',
      'shortcuts-help'
    ]);

    const command = actions[actions.length - 1];
    expect(command.label).toBe('键盘快捷键');
    expect(command.group).toBe('导航');
    expect(command.keywords).toEqual(
      expect.arrayContaining(['shortcut', 'shortcuts', 'keyboard', 'help', '快捷键', '帮助'])
    );
    expect(matchedIds(actions, '快捷键')).toContain('shortcuts-help');

    command.run();
    expect(onOpenShortcutsHelp).toHaveBeenCalledTimes(1);
  });

  it('未提供 onOpenShortcutsHelp 时不追加键盘快捷键命令', () => {
    const actions = buildNavigationCommands(makeHandlers());

    expect(actions).toHaveLength(9);
    expect(actions.map((action) => action.id)).not.toContain('shortcuts-help');
  });

  it('activeView 命中的视图命令带「当前」hint，其余命令无 hint', () => {
    const viewIds = [
      'view-main',
      'view-worktrees',
      'view-bots',
      'view-timeline',
      'view-workflows',
      'view-ecosystem'
    ];
    const actions = buildNavigationCommands({ ...makeHandlers(), activeView: 'worktrees' });
    const byId = new Map(actions.map((action) => [action.id, action]));

    expect(byId.get('view-worktrees')?.hint).toBe('当前');
    for (const id of viewIds) {
      if (id === 'view-worktrees') continue;
      expect(byId.get(id)?.hint).toBeUndefined();
    }
    for (const id of ['open-external-agents', 'open-remote-hosts', 'cycle-theme']) {
      expect(byId.get(id)?.hint).toBeUndefined();
    }
  });

  it('activeView 为 main 时 view-main 带「当前」hint', () => {
    const actions = buildNavigationCommands({ ...makeHandlers(), activeView: 'main' });
    const byId = new Map(actions.map((action) => [action.id, action]));

    expect(byId.get('view-main')?.hint).toBe('当前');
    for (const id of [
      'view-worktrees',
      'view-bots',
      'view-timeline',
      'view-workflows',
      'view-ecosystem'
    ]) {
      expect(byId.get(id)?.hint).toBeUndefined();
    }
  });

  it('不传 activeView 时所有视图命令无 hint，外部与主题命令不受影响', () => {
    const actions = buildNavigationCommands({
      ...makeHandlers('dark'),
      onOpenShortcutsHelp: vi.fn()
    });
    const byId = new Map(actions.map((action) => [action.id, action]));

    for (const id of [
      'view-main',
      'view-worktrees',
      'view-bots',
      'view-timeline',
      'view-workflows',
      'view-ecosystem',
      'open-external-agents',
      'open-remote-hosts',
      'cycle-theme',
      'shortcuts-help'
    ]) {
      expect(byId.get(id)?.hint).toBeUndefined();
    }
    expect(byId.get('cycle-theme')?.label).toContain('深色');
  });

  it('主题命令 hint 与 activeView 无关且保持原样', () => {
    const actions = buildNavigationCommands({ ...makeHandlers('light'), activeView: 'ecosystem' });
    const byId = new Map(actions.map((action) => [action.id, action]));

    expect(byId.get('view-ecosystem')?.hint).toBe('当前');
    expect(byId.get('cycle-theme')?.hint).toBeUndefined();
    expect(byId.get('cycle-theme')?.label).toContain('浅色');
    expect(byId.get('open-external-agents')?.hint).toBeUndefined();
    expect(byId.get('open-remote-hosts')?.hint).toBeUndefined();
  });

  it('切换主题文案反映当前主题偏好', () => {
    expect(themeCommandLabel('light')).toContain('浅色');
    expect(themeCommandLabel('dark')).toContain('深色');
    expect(themeCommandLabel('system')).toContain('跟随系统');
    expect(themeCommandLabel(undefined)).toBe('切换主题');

    const darkActions = buildNavigationCommands(makeHandlers('dark'));
    const theme = darkActions.find((action) => action.id === 'cycle-theme');
    expect(theme?.label).toContain('深色');

    const lightActions = buildNavigationCommands(makeHandlers('light'));
    const lightTheme = lightActions.find((action) => action.id === 'cycle-theme');
    expect(lightTheme?.label).toContain('浅色');
  });
});
