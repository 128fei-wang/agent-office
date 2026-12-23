import type { CommandAction } from './CommandPalette';
import { VIEW_SHORTCUT_KEYS } from '../shell/shortcuts';

export type NavigationView = 'main' | 'worktrees' | 'bots' | 'timeline' | 'workflows' | 'ecosystem';

export interface NavigationHandlers {
  onSelectView: (view: NavigationView) => void;
  onOpenExternalAgents: () => void;
  onOpenRemoteHosts: () => void;
  onCycleTheme: () => void;
  themePreference?: string;
  activeView?: NavigationView;
  onOpenShortcutsHelp?: () => void;
}

const THEME_LABELS: Record<string, string> = {
  light: '浅色',
  dark: '深色',
  system: '跟随系统'
};

export function themeCommandLabel(themePreference?: string): string {
  const current = themePreference ? THEME_LABELS[themePreference] : undefined;
  return current ? `切换主题（当前：${current}）` : '切换主题';
}

export function buildNavigationCommands(handlers: NavigationHandlers): CommandAction[] {
  const currentHint = (view: NavigationView) => ({
    hint: handlers.activeView === view ? '当前' : `g ${VIEW_SHORTCUT_KEYS[view]}`
  });

  const commands: CommandAction[] = [
    {
      id: 'view-main',
      label: '主会话',
      keywords: ['main', 'session', 'chat', '主会话', '工作台', 'home'],
      group: '导航',
      ...currentHint('main'),
      run: () => handlers.onSelectView('main')
    },
    {
      id: 'view-worktrees',
      label: '工作树',
      keywords: ['worktree', 'worktrees', 'diff', 'race', 'pr', '工作树', '竞速', '改动'],
      group: '导航',
      ...currentHint('worktrees'),
      run: () => handlers.onSelectView('worktrees')
    },
    {
      id: 'view-bots',
      label: 'AI 同事',
      keywords: ['bot', 'bots', 'colleague', 'colleagues', 'ai', '同事', '智能体'],
      group: '导航',
      ...currentHint('bots'),
      run: () => handlers.onSelectView('bots')
    },
    {
      id: 'view-timeline',
      label: '协作时间线',
      keywords: ['timeline', 'trace', 'replay', '时间线', '回放', '追踪'],
      group: '导航',
      ...currentHint('timeline'),
      run: () => handlers.onSelectView('timeline')
    },
    {
      id: 'view-workflows',
      label: '流程与自动化',
      keywords: ['workflow', 'workflows', 'automation', 'automations', '流程', '工作流', '自动化'],
      group: '导航',
      ...currentHint('workflows'),
      run: () => handlers.onSelectView('workflows')
    },
    {
      id: 'view-ecosystem',
      label: '生态中心',
      keywords: ['ecosystem', 'mcp', 'plugin', 'plugins', 'radar', '生态', '插件', '雷达'],
      group: '导航',
      ...currentHint('ecosystem'),
      run: () => handlers.onSelectView('ecosystem')
    },
    {
      id: 'open-external-agents',
      label: '添加外部 Agent',
      keywords: ['external', 'agent', 'invite', 'tunnel', 'a2a', '外部', '邀请', '隧道'],
      group: '导航',
      run: () => handlers.onOpenExternalAgents()
    },
    {
      id: 'open-remote-hosts',
      label: '主机、配对与放置',
      keywords: [
        'host',
        'hosts',
        'pair',
        'pairing',
        'device',
        'remote',
        '主机',
        '配对',
        '设备',
        '远程'
      ],
      group: '导航',
      run: () => handlers.onOpenRemoteHosts()
    },
    {
      id: 'cycle-theme',
      label: themeCommandLabel(handlers.themePreference),
      keywords: ['theme', 'dark', 'light', 'mode', '主题', '深色', '浅色'],
      group: '导航',
      run: () => handlers.onCycleTheme()
    }
  ];

  if (handlers.onOpenShortcutsHelp) {
    commands.push({
      id: 'shortcuts-help',
      label: '键盘快捷键',
      keywords: ['shortcut', 'shortcuts', 'keyboard', 'help', '快捷键', '帮助'],
      group: '导航',
      hint: '?',
      run: () => handlers.onOpenShortcutsHelp?.()
    });
  }

  return commands;
}
