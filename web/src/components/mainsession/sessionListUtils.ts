import type { AgentSessionSummary } from '../../api/types';
import { formatSessionTitle, formatWorkspaceName, normalizeText } from './sessionUtils';

export interface SessionListFilterOptions {
  query?: string;
  showArchived?: boolean;
}

export interface SessionWorkspaceGroup {
  workspaceId: string;
  workspaceName: string;
  sessions: AgentSessionSummary[];
}

export interface NextSelectedSessionIdInput {
  sessions: readonly AgentSessionSummary[];
  currentId?: string | null;
  urlId?: string | null;
}

function sessionTimestamp(session: AgentSessionSummary): number | null {
  const parsed = Date.parse(normalizeText(session.updatedAt));
  return Number.isFinite(parsed) ? parsed : null;
}

function compareSessionsByUpdatedAt(
  left: { session: AgentSessionSummary; index: number },
  right: { session: AgentSessionSummary; index: number }
): number {
  const leftTimestamp = sessionTimestamp(left.session);
  const rightTimestamp = sessionTimestamp(right.session);
  if (leftTimestamp !== rightTimestamp) {
    if (leftTimestamp === null) return 1;
    if (rightTimestamp === null) return -1;
    return rightTimestamp - leftTimestamp;
  }
  return left.index - right.index;
}

function sessionWorkspaceKey(session: AgentSessionSummary): string {
  const workspaceId = normalizeText(session.workspaceId);
  if (workspaceId) return workspaceId;
  const workspaceName = normalizeText(session.workspaceName);
  if (workspaceName) return `name:${workspaceName}`;
  return 'ungrouped';
}

function sessionWorkspaceName(session: AgentSessionSummary): string {
  const workspaceName = normalizeText(session.workspaceName);
  if (workspaceName) return workspaceName;
  return formatWorkspaceName(session);
}

function searchableSessionText(session: AgentSessionSummary): string {
  const workspace = normalizeText(session.workspaceName) || formatWorkspaceName(session);
  const agent = normalizeText(session.agentName) || normalizeText(session.agentKind);
  return [formatSessionTitle(session), workspace, agent].filter(Boolean).join('\n').toLowerCase();
}

export function isSessionArchived(session: AgentSessionSummary): boolean {
  const archivedAt = (session as AgentSessionSummary & { archivedAt?: unknown }).archivedAt;
  return typeof archivedAt === 'string' && archivedAt.trim().length > 0;
}

export function filterSessions(
  sessions: readonly AgentSessionSummary[],
  options: SessionListFilterOptions
): AgentSessionSummary[] {
  const query = normalizeText(options.query).toLowerCase();
  const showArchived = options.showArchived === true;

  return sessions.filter((session) => {
    const archived = isSessionArchived(session);
    if (showArchived ? !archived : archived) return false;
    if (!query) return true;
    return searchableSessionText(session).includes(query);
  });
}

export function groupSessionsByWorkspace(
  sessions: readonly AgentSessionSummary[]
): SessionWorkspaceGroup[] {
  const ordered = sessions
    .map((session, index) => ({ session, index }))
    .sort(compareSessionsByUpdatedAt);
  const groups = new Map<string, SessionWorkspaceGroup>();

  for (const { session } of ordered) {
    const key = sessionWorkspaceKey(session);
    const existing = groups.get(key);
    if (existing) {
      if (existing.workspaceName === '未命名工作区') {
        existing.workspaceName = sessionWorkspaceName(session);
      }
      existing.sessions.push(session);
      continue;
    }
    groups.set(key, {
      workspaceId: normalizeText(session.workspaceId) || normalizeText(session.workspaceName),
      workspaceName: sessionWorkspaceName(session),
      sessions: [session]
    });
  }

  return Array.from(groups.values());
}

export function nextSelectedSessionId({
  sessions,
  currentId,
  urlId
}: NextSelectedSessionIdInput): string {
  const current = normalizeText(currentId);
  if (current && sessions.some((session) => session.id === current)) return current;

  const fromUrl = normalizeText(urlId);
  if (fromUrl && sessions.some((session) => session.id === fromUrl)) return fromUrl;

  return sessions[0]?.id || '';
}
