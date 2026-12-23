import type { AgentSessionSummary } from '../../api/types';
import type { CommandAction } from './CommandPalette';

export const MAX_SESSION_COMMANDS = 20;
export const SESSION_COMMAND_PREFIX = 'session:';

const SESSION_COMMAND_LABEL_LIMIT = 70;
const UNTITLED_SESSION_LABEL = '未命名会话';
const SESSION_COMMAND_GROUP = '会话';
const SESSION_COMMAND_KEYWORDS = ['会话', 'session', 'switch'];

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function uniqueKeywords(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const value of values) {
    const keyword = cleanText(value);
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    keywords.push(keyword);
  }
  return keywords;
}

function isArchived(session: AgentSessionSummary): boolean {
  return typeof session.archivedAt === 'string' && session.archivedAt.length > 0;
}

export function buildSessionCommands(
  sessions: readonly AgentSessionSummary[],
  handlers: { selectedSessionId?: string; onSelectSession: (sessionId: string) => void }
): CommandAction[] {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];
  if (!handlers || typeof handlers.onSelectSession !== 'function') return [];

  const selectedSessionId = cleanText(handlers.selectedSessionId);
  const commands: CommandAction[] = [];

  for (const session of sessions) {
    if (commands.length >= MAX_SESSION_COMMANDS) break;
    if (!session || typeof session !== 'object') continue;

    const sessionId = cleanText(session.id);
    if (!sessionId || isArchived(session)) continue;

    const title = cleanText(session.title);
    const label = (title || UNTITLED_SESSION_LABEL).slice(0, SESSION_COMMAND_LABEL_LIMIT);
    const isCurrent = Boolean(selectedSessionId) && selectedSessionId === sessionId;

    commands.push({
      id: `${SESSION_COMMAND_PREFIX}${sessionId}`,
      label,
      keywords: uniqueKeywords([
        title,
        session.workspaceName,
        session.agentName,
        session.agentKind,
        session.model,
        session.status,
        ...SESSION_COMMAND_KEYWORDS
      ]),
      ...(isCurrent ? { hint: '当前' } : {}),
      group: SESSION_COMMAND_GROUP,
      run: () => handlers.onSelectSession(sessionId)
    });
  }

  return commands;
}
