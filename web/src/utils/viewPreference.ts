import type { WorkspaceView } from '../components/shell/WorkspaceNav';

export const VIEW_STORAGE_KEY = 'agent-office.workspace.view.v1';

export const WORKSPACE_VIEWS: WorkspaceView[] = [
  'main',
  'worktrees',
  'bots',
  'timeline',
  'workflows',
  'ecosystem'
];

export function isWorkspaceView(value: unknown): value is WorkspaceView {
  return typeof value === 'string' && (WORKSPACE_VIEWS as string[]).includes(value);
}

function defaultStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadViewPreference(storage?: Pick<Storage, 'getItem'> | null): WorkspaceView {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return 'main';
  try {
    const value = target.getItem(VIEW_STORAGE_KEY);
    return isWorkspaceView(value) ? value : 'main';
  } catch {
    return 'main';
  }
}

export function saveViewPreference(
  view: WorkspaceView,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  if (!isWorkspaceView(view)) return;
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return;
  try {
    target.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // localStorage may be unavailable or quota-limited; preference is best-effort.
  }
}
