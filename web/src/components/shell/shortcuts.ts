import type { WorkspaceView } from './WorkspaceNav';

export const VIEW_SHORTCUT_KEYS: Record<WorkspaceView, string> = {
  main: 'm',
  worktrees: 'w',
  bots: 'b',
  timeline: 't',
  workflows: 'f',
  ecosystem: 'e'
};

const VIEW_ORDER: WorkspaceView[] = [
  'main',
  'worktrees',
  'bots',
  'timeline',
  'workflows',
  'ecosystem'
];

const VIEW_LABELS: Record<WorkspaceView, string> = {
  main: '主会话',
  worktrees: '工作树',
  bots: 'AI 同事',
  timeline: '协作时间线',
  workflows: '流程与自动化',
  ecosystem: '生态中心'
};

export function matchChordView(key: string): WorkspaceView | null {
  if (typeof key !== 'string') return null;
  const normalized = key.trim().toLowerCase();
  if (!normalized) return null;
  for (const view of VIEW_ORDER) {
    if (VIEW_SHORTCUT_KEYS[view] === normalized) return view;
  }
  return null;
}

export const PANEL_SHORTCUT_KEYS = { needsyou: 'n', external: 'x' } as const;
export type PanelShortcut = keyof typeof PANEL_SHORTCUT_KEYS;

export function matchPanelChord(key: string): PanelShortcut | null {
  if (typeof key !== 'string') return null;
  const normalized = key.trim().toLowerCase();
  if (!normalized) return null;
  for (const panel of Object.keys(PANEL_SHORTCUT_KEYS) as PanelShortcut[]) {
    if (PANEL_SHORTCUT_KEYS[panel] === normalized) return panel;
  }
  return null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const element = target as Partial<HTMLElement>;
  const tagName = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true;
  if (element.isContentEditable === true) return true;
  if (typeof element.getAttribute === 'function') {
    const contentEditable = element.getAttribute('contenteditable');
    if (typeof contentEditable === 'string' && contentEditable.toLowerCase() !== 'false') {
      return true;
    }
    const role = element.getAttribute('role');
    if (typeof role === 'string' && role.toLowerCase() === 'textbox') return true;
  }
  return false;
}

export function viewShortcutHint(view: WorkspaceView): string {
  const key = VIEW_SHORTCUT_KEYS[view];
  return key ? `g 然后 ${key}` : 'g';
}

export interface ShortcutRow {
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: '导航',
    rows: VIEW_ORDER.map((view) => ({
      keys: ['G', VIEW_SHORTCUT_KEYS[view].toUpperCase()],
      label: VIEW_LABELS[view]
    }))
  },
  {
    title: '列表',
    rows: [
      { keys: ['J'], label: '下一项（Needs You 收件箱 / 工作树看板）' },
      { keys: ['K'], label: '上一项（Needs You 收件箱 / 工作树看板）' },
      { keys: ['Home'], label: '第一项' },
      { keys: ['End'], label: '最后一项' }
    ]
  },
  {
    title: '面板',
    rows: [
      { keys: ['G', 'N'], label: '需要你处理（Needs You 收件箱）' },
      { keys: ['G', 'X'], label: '添加外部 Agent' }
    ]
  },
  {
    title: '全局',
    rows: [
      { keys: ['⌘K'], label: '快速打开命令面板' },
      { keys: ['?'], label: '键盘快捷键帮助' },
      { keys: ['Esc'], label: '关闭浮层或取消等待' }
    ]
  },
  {
    title: '输入',
    rows: [
      { keys: ['Enter'], label: '发送消息' },
      { keys: ['Shift', 'Enter'], label: '换行' },
      { keys: ['⌘S'], label: '保存文件或编辑器' }
    ]
  }
];
