import type {
  AgentEvent,
  AgentRuntimeInfo,
  AgentSessionDiff,
  AgentSessionSummary,
  Workspace
} from '../../api/types';

export const MAX_STORED_EVENTS = 2000;
export const MAX_VISIBLE_EVENTS = 500;
export const TOOL_RESULT_PREVIEW_CHARS = 3000;

const STACK_FRAME_PATTERN = /^\s*at\s+.+$/;
const STATUS_LABELS: Record<string, string> = {
  starting: '启动中',
  idle: '空闲',
  running: '运行中',
  waiting_permission: '等待审批',
  exited: '已退出',
  failed: '失败',
  stopped: '已停止'
};

const PERMISSION_MODE_LABELS: Record<string, string> = {
  supervised: '每次操作前确认',
  'auto-edits': '自动接受文件编辑，危险操作前确认（推荐）',
  auto: '全自动'
};

const PERMISSION_MODE_SUMMARIES: Record<string, string> = {
  supervised: '每次操作前确认',
  'auto-edits': '自动接受文件编辑',
  auto: '全自动'
};

const PERMISSION_DECISION_LABELS: Record<string, string> = {
  allow: '已允许',
  allow_always: '已始终允许',
  deny: '已拒绝'
};

const KNOWN_EVENT_TYPES = new Set([
  'user_message',
  'assistant_text',
  'tool_use',
  'tool_result',
  'permission_request',
  'turn_complete',
  'error',
  'exited'
]);

export interface PermissionResolvedState {
  decision: string;
  event: AgentEvent;
}

export interface PermissionEntry {
  requestId: string;
  request: AgentEvent;
  seq: number;
  resolved?: PermissionResolvedState;
}

export interface EventThreadItem {
  kind: 'event';
  key: string;
  event: AgentEvent;
}

export interface ToolThreadItem {
  kind: 'tool';
  key: string;
  event: AgentEvent;
  result?: AgentEvent;
}

export type ThreadItem = EventThreadItem | ToolThreadItem;

export interface TruncatedToolResult {
  text: string;
  truncated: boolean;
}

export interface SessionDiffOverview {
  summary: string;
  stat: string;
  patch: string;
  files: AgentSessionDiff['files'];
  truncated: boolean;
  empty: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstNonEmptyText(...values: unknown[]): string {
  for (const value of values) {
    const text = normalizeText(value);
    if (text) return text;
  }
  return '';
}

function finiteNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function compactSingleLine(value: string, max = 160): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= max) return singleLine;
  return `${singleLine.slice(0, max)}…`;
}

export function normalizeSessionStatus(status: unknown): string {
  const normalized = normalizeText(status).toLowerCase();
  return normalized && normalized in STATUS_LABELS ? normalized : 'unknown';
}

export function formatSessionStatus(status: unknown): string {
  const normalized = normalizeText(status).toLowerCase();
  return STATUS_LABELS[normalized] || '未知状态';
}

export function formatPermissionMode(mode: unknown, compact = false): string {
  const normalized = normalizeText(mode).toLowerCase();
  const labels = compact ? PERMISSION_MODE_SUMMARIES : PERMISSION_MODE_LABELS;
  return (
    labels[normalized] || (compact ? '自动接受文件编辑' : PERMISSION_MODE_LABELS['auto-edits'])
  );
}

export function formatPermissionDecision(decision: unknown): string {
  const normalized = normalizeText(decision).toLowerCase();
  return PERMISSION_DECISION_LABELS[normalized] || '已处理';
}

export function formatWorkspaceName(workspace?: Workspace | AgentSessionSummary | null): string {
  if (!workspace) return '未命名工作区';
  if ('workspaceName' in workspace) {
    return (
      firstNonEmptyText(workspace.workspaceName, workspace.workspacePath, workspace.workspaceId) ||
      '未命名工作区'
    );
  }
  return firstNonEmptyText(workspace.name, workspace.path, workspace.id) || '未命名工作区';
}

export function formatSessionTitle(session: AgentSessionSummary): string {
  return firstNonEmptyText(session.title, session.workspaceName, session.agentName, '新会话');
}

export function formatSessionAgentMeta(session: AgentSessionSummary): string {
  const agent = firstNonEmptyText(session.agentName, session.agentKind, 'Agent');
  const model = normalizeText(session.model);
  const effort = normalizeText(session.effort);
  const modelLabel = model ? (effort ? `${model} · ${effort}` : model) : '';
  return modelLabel ? `${agent} · ${modelLabel}` : agent;
}

export function formatRelativeOrLocalTime(value: unknown, now = Date.now()): string {
  const iso = normalizeText(value);
  if (!iso) return '';
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return iso;
  const diffMs = now - timestamp;
  if (diffMs >= 0 && diffMs < 60_000) return '刚刚';
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)} 分钟前`;
  }
  if (diffMs >= 3_600_000 && diffMs < 86_400_000) {
    return `${Math.floor(diffMs / 3_600_000)} 小时前`;
  }
  try {
    return new Date(timestamp).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  } catch {
    return iso;
  }
}

export function formatDuration(durationMs: unknown): string {
  const ms = finiteNumber(durationMs);
  if (ms === null || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatCost(costUsd: unknown): string {
  const cost = finiteNumber(costUsd);
  if (cost === null || cost < 0) return '';
  return `$${cost.toFixed(2)}`;
}

export function isAgentAvailable(agent: AgentRuntimeInfo): boolean {
  if (typeof agent.available === 'boolean') return agent.available;
  return agent.found === true;
}

export function formatAgentAvailability(agent: AgentRuntimeInfo): string {
  if (isAgentAvailable(agent)) return '可用';
  if (agent.found === false) return '未安装';
  return '不可用';
}

export function formatAgentReason(agent: AgentRuntimeInfo): string {
  if (isAgentAvailable(agent)) {
    const version = normalizeText(agent.version);
    return version ? `版本 ${version}` : '已就绪';
  }
  const reason = compactSingleLine(normalizeText(agent.reason), 140);
  if (reason) return reason;
  if (agent.found === false) return '未检测到本地 CLI，请先安装并登录。';
  return '暂时无法启动，请检查安装与登录状态。';
}

export function supportedEffortsFor(agent?: AgentRuntimeInfo | null): string[] {
  if (!agent || !Array.isArray(agent.supportedEfforts)) return [];
  return Array.from(
    new Set(agent.supportedEfforts.map((effort) => normalizeText(effort)).filter(Boolean))
  );
}

export function formatJsonValue(value: unknown, space = 2): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const serialized = JSON.stringify(value, null, space);
    return serialized ?? String(value);
  } catch {
    return String(value);
  }
}

export function formatToolInputSummary(toolName: unknown, input: unknown): string {
  const name = normalizeText(toolName).toLowerCase();
  const record = isRecord(input) ? input : null;

  if (record) {
    if (name === 'bash' || name === 'shell' || name === 'terminal') {
      const command = firstNonEmptyText(record.command, record.cmd);
      if (command) return compactSingleLine(command.split(/\r?\n/)[0] || command, 180);
    }

    if (
      name === 'edit' ||
      name === 'write' ||
      name === 'read' ||
      name === 'multiedit' ||
      name === 'notebookedit'
    ) {
      const filePath = firstNonEmptyText(
        record.file_path,
        record.filePath,
        record.path,
        record.notebook_path
      );
      if (filePath) return compactSingleLine(filePath, 180);
    }

    if (name === 'glob' || name === 'grep') {
      const pattern = firstNonEmptyText(record.pattern, record.glob);
      const searchPath = firstNonEmptyText(record.path, record.cwd);
      if (pattern && searchPath) return compactSingleLine(`${pattern} · ${searchPath}`, 180);
      if (pattern) return compactSingleLine(pattern, 180);
      if (searchPath) return compactSingleLine(searchPath, 180);
    }
  }

  if (input === undefined || input === null || input === '') return '';
  return compactSingleLine(formatJsonValue(input, 0), 180);
}

export function toolUseEventId(event: AgentEvent): string {
  return firstNonEmptyText(event.toolUseId, event.id, event.callId);
}

export function toolResultContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (isRecord(part)) {
          return firstNonEmptyText(part.text, part.content, formatJsonValue(part));
        }
        return formatJsonValue(part);
      })
      .filter(Boolean)
      .join('\n');
    return text;
  }
  return formatJsonValue(content);
}

export function truncateToolResult(
  content: unknown,
  maxChars = TOOL_RESULT_PREVIEW_CHARS
): TruncatedToolResult {
  const full = toolResultContent(content);
  if (full.length <= maxChars) return { text: full, truncated: false };
  return {
    text: `${full.slice(0, maxChars)}\n…`,
    truncated: true
  };
}

export function sanitizeEventMessage(value: unknown, maxChars = 800): string {
  const raw = normalizeText(value) || formatJsonValue(value);
  const withoutStack = raw
    .split(/\r?\n/)
    .filter((line) => !STACK_FRAME_PATTERN.test(line))
    .join('\n')
    .trim();
  if (withoutStack.length <= maxChars) return withoutStack;
  return `${withoutStack.slice(0, maxChars)}…`;
}

export function formatActionError(error: unknown, fallback: string): string {
  const detail =
    error instanceof Error
      ? normalizeText(error.message)
      : isRecord(error)
        ? firstNonEmptyText(error.message, error.error)
        : normalizeText(error);
  const firstLine = detail.split(/\r?\n/)[0] || '';
  const code =
    isRecord(error) && typeof error.code === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(error.code)
      ? error.code
      : '';
  if (/[\u3400-\u9fff]/.test(firstLine)) {
    return firstLine.includes(fallback) ? firstLine : `${fallback}：${firstLine}`;
  }
  if (code) return `${fallback}（错误码：${code}）`;
  return `${fallback}。`;
}

export function latestEventSeq(events: AgentEvent[]): number {
  let latest = 0;
  for (const event of events) {
    const seq = finiteNumber(event.seq);
    if (seq !== null && seq > latest) latest = seq;
  }
  return latest;
}

export function mergeEvents(
  current: AgentEvent[],
  incoming: AgentEvent[],
  limit = MAX_STORED_EVENTS
): AgentEvent[] {
  const bySeq = new Map<number, AgentEvent>();
  for (const event of current) {
    const seq = finiteNumber(event?.seq);
    if (seq !== null && seq >= 0) bySeq.set(seq, event);
  }
  for (const event of incoming) {
    const seq = finiteNumber(event?.seq);
    if (seq !== null && seq >= 0) bySeq.set(seq, event);
  }
  const merged = Array.from(bySeq.values()).sort((left, right) => left.seq - right.seq);
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

export function extractPermissionEntries(events: AgentEvent[]): PermissionEntry[] {
  const entries = new Map<string, PermissionEntry>();
  const ordered = mergeEvents([], events, MAX_STORED_EVENTS);

  for (const event of ordered) {
    if (event.type === 'permission_request') {
      const requestId = normalizeText(event.requestId);
      if (!requestId) continue;
      const existing = entries.get(requestId);
      entries.set(requestId, {
        requestId,
        request: event,
        seq: existing ? existing.seq : event.seq,
        resolved: existing?.resolved
      });
    } else if (event.type === 'permission_resolved') {
      const requestId = normalizeText(event.requestId);
      if (!requestId) continue;
      const existing = entries.get(requestId);
      const resolved: PermissionResolvedState = {
        decision: normalizeText(event.decision) || 'resolved',
        event
      };
      if (existing) {
        entries.set(requestId, { ...existing, resolved });
      }
    }
  }

  return Array.from(entries.values()).sort((left, right) => left.seq - right.seq);
}

export function extractPendingPermissions(events: AgentEvent[]): PermissionEntry[] {
  return extractPermissionEntries(events).filter((entry) => !entry.resolved);
}

export function eventRenderKey(event: AgentEvent, fallbackIndex = 0): string {
  const seq = finiteNumber(event?.seq);
  if (seq !== null) return `${event.type || 'event'}-${seq}`;
  const ts = normalizeText(event?.ts) || 'no-ts';
  return `${event.type || 'event'}-${ts}-${fallbackIndex}`;
}

function toolResultName(event: AgentEvent): string {
  return normalizeText(event.toolName ?? event.name).toLowerCase();
}

export function buildThreadItems(events: AgentEvent[]): ThreadItem[] {
  const ordered = mergeEvents([], events, MAX_STORED_EVENTS);
  const items: ThreadItem[] = [];
  const openToolIndexes: number[] = [];
  const latestToolIndexByUseId = new Map<string, number>();

  for (const event of ordered) {
    if (event.type === 'tool_use') {
      const index = items.length;
      items.push({
        kind: 'tool',
        key: eventRenderKey(event, index),
        event
      });
      openToolIndexes.push(index);
      const useId = toolUseEventId(event);
      if (useId) latestToolIndexByUseId.set(useId, index);
      continue;
    }

    if (event.type === 'tool_result') {
      let matchingIndex = -1;
      const useId = toolUseEventId(event);
      if (useId) {
        const candidate = latestToolIndexByUseId.get(useId);
        if (candidate !== undefined) {
          const item = items[candidate];
          if (item?.kind === 'tool' && !item.result) matchingIndex = candidate;
        }
      }

      if (matchingIndex < 0) {
        const name = toolResultName(event);
        for (let index = openToolIndexes.length - 1; index >= 0; index -= 1) {
          const candidate = openToolIndexes[index];
          const item = items[candidate];
          if (!item || item.kind !== 'tool' || item.result) continue;
          if (!name || normalizeText(item.event.name).toLowerCase() === name) {
            matchingIndex = candidate;
            break;
          }
        }
      }

      if (matchingIndex < 0) {
        for (let index = openToolIndexes.length - 1; index >= 0; index -= 1) {
          const candidate = openToolIndexes[index];
          const item = items[candidate];
          if (item?.kind === 'tool' && !item.result) {
            matchingIndex = candidate;
            break;
          }
        }
      }

      if (matchingIndex >= 0) {
        const item = items[matchingIndex];
        if (item?.kind === 'tool') {
          items[matchingIndex] = { ...item, result: event };
        }
      } else {
        items.push({
          kind: 'event',
          key: eventRenderKey(event, items.length),
          event
        });
      }
      continue;
    }

    if (event.type === 'permission_resolved') continue;
    if (!KNOWN_EVENT_TYPES.has(event.type)) continue;
    if (event.type === 'permission_request' && !normalizeText(event.requestId)) continue;

    items.push({
      kind: 'event',
      key: eventRenderKey(event, items.length),
      event
    });
  }

  return items;
}

export function buildSessionDiffOverview(diff: AgentSessionDiff): SessionDiffOverview {
  const files = Array.isArray(diff.files) ? diff.files : [];
  const summary = normalizeText(diff.summary);
  const stat = normalizeText(diff.stat);
  const patch = typeof diff.patch === 'string' ? diff.patch : '';
  return {
    summary,
    stat,
    patch,
    files,
    truncated: diff.truncated === true,
    empty: !summary && !stat && !patch && files.length === 0
  };
}
