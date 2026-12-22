import type {
  AgentEvent,
  AgentSessionSummary,
  NeedsYouItem,
  Transcript,
  WorkflowAsk
} from '../api/types';
import { collectAttention, findLinkedOpenGate } from '../components/needsyou/attention';

export const LOCAL_NOTIFICATION_PREFERENCE_KEY = 'agent-office.local-notifications.enabled.v1';
export const LOCAL_NOTIFICATION_SEEN_KEY = 'agent-office.local-notifications.seen.v1';
export const NEEDS_YOU_SEEN_KEY = 'agent-office.needs-you-seen.v1';
export const NEEDS_YOU_MUTE_KEY = 'agent-office.needs-you-mute.v1';
export const MAX_NEEDS_YOU_SEEN_IDS = 300;
export const MAX_SEEN_NOTIFICATION_KEYS = 200;
export const MAX_LOCAL_NOTIFICATION_CANDIDATES = 20;
export const MAX_NOTIFICATION_LABEL_LENGTH = 36;
export const NOTIFICATION_BODY = '有新的待处理事项，请打开 Agent Office 处理。';
const MAX_NOTIFICATION_TITLE_LENGTH = 80;
const MAX_NOTIFICATION_BODY_LENGTH = 180;

export type LocalNotificationPermission = 'unsupported' | 'default' | 'granted' | 'denied';
export type NotificationKind = 'gate' | 'waiting' | 'workflow_ask' | 'session_permission';

export interface LocalNotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface NotificationLike {
  onclick: (() => void) | null;
  close?: () => void;
}

export interface NotificationConstructorLike {
  new (title: string, options?: NotificationOptions): NotificationLike;
  permission?: NotificationPermission | string;
  requestPermission?: () =>
    Promise<NotificationPermission | string> | NotificationPermission | string;
}

export interface NotificationCandidate {
  key: string;
  kind: NotificationKind;
  title: string;
  body: string;
  sessionId?: string;
}

export interface NotificationCollectionOptions {
  maxCandidates?: number;
}

export interface WorkflowAskNotificationSource {
  asks?: readonly WorkflowAsk[] | null;
}

export interface LocalNotificationSnapshot {
  transcript?: Transcript | null;
  workflowAsks?: readonly WorkflowAsk[] | WorkflowAskNotificationSource | null;
  mainSessions?: readonly AgentSessionSummary[] | null;
  sessionEvents?:
    | ReadonlyMap<string, readonly AgentEvent[]>
    | Readonly<Record<string, readonly AgentEvent[] | undefined>>
    | null;
  maxCandidates?: number;
}

export interface NotificationDeliveryPolicy {
  allowed: boolean;
  reason:
    | 'disabled'
    | 'unsupported'
    | 'denied'
    | 'permission_pending'
    | 'hidden'
    | 'focused'
    | 'muted'
    | '';
}

export interface BackgroundNotificationGate {
  hidden?: boolean;
  visibilityState?: string;
  hasFocus?: boolean;
  muted?: boolean;
}

export interface NotificationDispatchResult {
  allowed: boolean;
  reason: NotificationDeliveryPolicy['reason'];
  delivered: string[];
  skipped: string[];
  seenKeys: string[];
}

export interface NotificationDispatchOptions {
  enabled: boolean;
  permission: LocalNotificationPermission;
  visibilityState: string;
  seenKeys: Iterable<string>;
  notificationApi?: NotificationConstructorLike | null;
  maxDeliveries?: number;
  onClick?: (candidate: NotificationCandidate) => void;
  /** When set, deliver only while the page is hidden/unfocused and not muted. */
  background?: BackgroundNotificationGate;
}

const TERMINAL_WORKFLOW_ASK_STATUSES = new Set([
  'answered',
  'resolved',
  'expired',
  'cancelled',
  'canceled',
  'failed',
  'completed',
  'timed_out',
  'timeout',
  'closed',
  'done'
]);

const NOTIFICATION_REDACTION_RULES: ReadonlyArray<{
  pattern: RegExp;
  replacement: string;
}> = [
  {
    pattern: /\b((?:authorization|cookie|set-cookie)\s*[:=]\s*)(?:bearer\s+)?([^\s,;]+)/gi,
    replacement: '$1[redacted]'
  },
  {
    pattern:
      /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd)\b(\s*[:=]\s*)([^\s,;]+)/gi,
    replacement: '$1$2[redacted]'
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}\b/gi,
    replacement: 'Bearer [redacted]'
  },
  {
    pattern: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g,
    replacement: '[redacted]'
  },
  {
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g,
    replacement: '[redacted]'
  },
  {
    pattern: /\bxox[abprs]-[A-Za-z0-9-]{8,}\b/g,
    replacement: '[redacted]'
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[redacted]'
  },
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: '[redacted-email]'
  }
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeCandidateLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(MAX_SEEN_NOTIFICATION_KEYS, Math.floor(value)));
}

function replaceControlCharacters(value: string): string {
  let output = '';
  for (const character of value) {
    const code = character.charCodeAt(0);
    output += code < 32 || code === 127 ? ' ' : character;
  }
  return output;
}

export function sanitizeNotificationText(
  value: unknown,
  maxLength = MAX_NOTIFICATION_LABEL_LENGTH
): string {
  if (typeof value !== 'string' || !Number.isFinite(maxLength) || maxLength < 1) return '';
  const limit = Math.min(160, Math.floor(maxLength));
  let normalized = replaceControlCharacters(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return '';
  for (const rule of NOTIFICATION_REDACTION_RULES) {
    normalized = normalized.replace(rule.pattern, rule.replacement);
  }
  const characters = Array.from(normalized);
  if (characters.length <= limit) return normalized;
  if (limit === 1) return '…';
  return `${characters
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

function resolveStorage(
  storage?: LocalNotificationStorage | null
): LocalNotificationStorage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function normalizeNotificationPermission(value: unknown): LocalNotificationPermission {
  if (value === 'granted' || value === 'denied' || value === 'default') return value;
  return 'unsupported';
}

export function getBrowserNotificationApi(): NotificationConstructorLike | null {
  if (typeof window === 'undefined' || typeof window.Notification !== 'function') {
    return null;
  }
  return window.Notification as unknown as NotificationConstructorLike;
}

export function getNotificationPermission(
  notificationApi?: NotificationConstructorLike | null
): LocalNotificationPermission {
  const api = notificationApi === undefined ? getBrowserNotificationApi() : notificationApi;
  if (!api) return 'unsupported';
  return normalizeNotificationPermission(api.permission);
}

export async function requestNotificationPermission(
  notificationApi?: NotificationConstructorLike | null
): Promise<LocalNotificationPermission> {
  const api = notificationApi === undefined ? getBrowserNotificationApi() : notificationApi;
  if (!api) return 'unsupported';
  const current = normalizeNotificationPermission(api.permission);
  if (current === 'granted' || current === 'denied' || current === 'unsupported') {
    return current;
  }
  if (typeof api.requestPermission !== 'function') return current;
  try {
    return normalizeNotificationPermission(await api.requestPermission());
  } catch {
    return 'default';
  }
}

export function loadNotificationEnabled(storage?: LocalNotificationStorage | null): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const raw = target.getItem(LOCAL_NOTIFICATION_PREFERENCE_KEY);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    return (
      Boolean(parsed) &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as { enabled?: unknown }).enabled === true
    );
  } catch {
    return false;
  }
}

export function saveNotificationEnabled(
  enabled: boolean,
  storage?: LocalNotificationStorage | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    target.setItem(
      LOCAL_NOTIFICATION_PREFERENCE_KEY,
      JSON.stringify({ enabled: Boolean(enabled) })
    );
    return true;
  } catch {
    return false;
  }
}

export function loadSeenNotificationKeys(storage?: LocalNotificationStorage | null): Set<string> {
  const target = resolveStorage(storage);
  if (!target) return new Set();
  try {
    const raw = target.getItem(LOCAL_NOTIFICATION_SEEN_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const keys = parsed
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
    return new Set(keys.slice(-MAX_SEEN_NOTIFICATION_KEYS));
  } catch {
    return new Set();
  }
}

export function saveSeenNotificationKeys(
  keys: Iterable<string>,
  storage?: LocalNotificationStorage | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const normalized = Array.from(
      new Set(
        Array.from(keys)
          .map((key) => key.trim())
          .filter(Boolean)
      )
    ).slice(-MAX_SEEN_NOTIFICATION_KEYS);
    target.setItem(LOCAL_NOTIFICATION_SEEN_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function canDeliverLocalNotification(input: {
  enabled: boolean;
  permission: LocalNotificationPermission;
  visibilityState: string;
}): NotificationDeliveryPolicy {
  if (!input.enabled) return { allowed: false, reason: 'disabled' };
  if (input.permission === 'unsupported') return { allowed: false, reason: 'unsupported' };
  if (input.permission === 'denied') return { allowed: false, reason: 'denied' };
  if (input.permission !== 'granted') return { allowed: false, reason: 'permission_pending' };
  if (input.visibilityState !== 'visible') return { allowed: false, reason: 'hidden' };
  return { allowed: true, reason: '' };
}

export function isWindowBackgrounded(input: {
  hidden?: boolean;
  visibilityState?: string;
  hasFocus?: boolean;
}): boolean {
  if (input.hidden === true) return true;
  if (input.visibilityState === 'hidden') return true;
  return input.hasFocus === false;
}

export function canSendBackgroundNotification(
  input: BackgroundNotificationGate & {
    enabled?: boolean;
    permission?: LocalNotificationPermission;
  }
): NotificationDeliveryPolicy {
  if (input.enabled === false) return { allowed: false, reason: 'disabled' };
  if (input.permission === 'unsupported') return { allowed: false, reason: 'unsupported' };
  if (input.permission === 'denied') return { allowed: false, reason: 'denied' };
  if (input.permission !== undefined && input.permission !== 'granted') {
    return { allowed: false, reason: 'permission_pending' };
  }
  if (input.muted) return { allowed: false, reason: 'muted' };
  if (!isWindowBackgrounded(input)) return { allowed: false, reason: 'focused' };
  return { allowed: true, reason: '' };
}

export function loadNeedsYouSeenIds(storage?: LocalNotificationStorage | null): string[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(NEEDS_YOU_SEEN_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids.slice(-MAX_NEEDS_YOU_SEEN_IDS);
  } catch {
    return [];
  }
}

export function saveNeedsYouSeenIds(
  ids: Iterable<string>,
  storage?: LocalNotificationStorage | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const seen = new Set<string>();
    for (const raw of ids) {
      if (typeof raw !== 'string') continue;
      const id = raw.trim();
      if (id) seen.add(id);
    }
    target.setItem(
      NEEDS_YOU_SEEN_KEY,
      JSON.stringify(Array.from(seen).slice(-MAX_NEEDS_YOU_SEEN_IDS))
    );
    return true;
  } catch {
    return false;
  }
}

export function loadNeedsYouMuted(storage?: LocalNotificationStorage | null): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    return target.getItem(NEEDS_YOU_MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveNeedsYouMuted(
  muted: boolean,
  storage?: LocalNotificationStorage | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    if (muted) target.setItem(NEEDS_YOU_MUTE_KEY, '1');
    else if (typeof target.removeItem === 'function') target.removeItem(NEEDS_YOU_MUTE_KEY);
    else target.setItem(NEEDS_YOU_MUTE_KEY, '0');
    return true;
  } catch {
    return false;
  }
}

export function limitNotificationCandidates(
  candidates: readonly NotificationCandidate[] | null | undefined,
  maxCandidates = MAX_LOCAL_NOTIFICATION_CANDIDATES
): NotificationCandidate[] {
  const limit = normalizeCandidateLimit(maxCandidates, MAX_LOCAL_NOTIFICATION_CANDIDATES);
  if (!Array.isArray(candidates) || limit === 0) return [];
  const seen = new Set<string>();
  const limited: NotificationCandidate[] = [];
  for (const raw of candidates) {
    if (!isRecord(raw)) continue;
    const key = trimmedText(raw.key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const title =
      sanitizeNotificationText(raw.title, MAX_NOTIFICATION_TITLE_LENGTH) || 'Agent Office';
    const body =
      sanitizeNotificationText(raw.body, MAX_NOTIFICATION_BODY_LENGTH) || NOTIFICATION_BODY;
    const candidate: NotificationCandidate = {
      key,
      kind: raw.kind as NotificationKind,
      title,
      body
    };
    const sessionId = trimmedText(raw.sessionId);
    if (sessionId) candidate.sessionId = sessionId;
    limited.push(candidate);
    if (limited.length >= limit) break;
  }
  return limited;
}

export function collectLocalNotificationCandidates(
  transcript: Transcript | null,
  options: NotificationCollectionOptions = {}
): NotificationCandidate[] {
  const attention = collectAttention(transcript);
  const candidates: NotificationCandidate[] = [];
  for (const gate of attention.openGates) {
    const id = String(gate.id || '').trim();
    if (!id) continue;
    candidates.push({
      key: `gate:${id}`,
      kind: 'gate',
      title: 'Agent Office：新的 Gate 待处理',
      body: NOTIFICATION_BODY
    });
  }
  for (const worker of attention.waitingWorkers) {
    const id = String(worker.id || '').trim();
    if (!id || findLinkedOpenGate(worker, attention.openGates)) continue;
    candidates.push({
      key: `waiting:${id}`,
      kind: 'waiting',
      title: 'Agent Office：Worker 正在等待处理',
      body: NOTIFICATION_BODY
    });
  }
  return limitNotificationCandidates(candidates, options.maxCandidates);
}

function workflowAskRows(
  input: readonly WorkflowAsk[] | WorkflowAskNotificationSource | null | undefined
): readonly WorkflowAsk[] {
  if (Array.isArray(input)) return input as readonly WorkflowAsk[];
  if (!isRecord(input) || !Array.isArray(input.asks)) return [];
  return input.asks as readonly WorkflowAsk[];
}

function isOpenWorkflowAsk(ask: WorkflowAsk): boolean {
  if (!isRecord(ask) || !trimmedText(ask.id)) return false;
  if (trimmedText(ask.answer) || trimmedText(ask.resolvedAt) || trimmedText(ask.expiredAt)) {
    return false;
  }
  return !TERMINAL_WORKFLOW_ASK_STATUSES.has(trimmedText(ask.status).toLowerCase());
}

export function collectWorkflowAskNotificationCandidates(
  input: readonly WorkflowAsk[] | WorkflowAskNotificationSource | null | undefined,
  options: NotificationCollectionOptions = {}
): NotificationCandidate[] {
  const candidates: NotificationCandidate[] = [];
  for (const ask of workflowAskRows(input)) {
    if (!isOpenWorkflowAsk(ask)) continue;
    const id = trimmedText(ask.id);
    const workflowLabel = sanitizeNotificationText(
      trimmedText(ask.workflowName) || trimmedText(ask.workflowId),
      MAX_NOTIFICATION_LABEL_LENGTH
    );
    candidates.push({
      key: `workflow-ask:${id}`,
      kind: 'workflow_ask',
      title: 'Agent Office：工作流等待回答',
      body: workflowLabel
        ? `工作流「${workflowLabel}」正在等待你的回答，请打开 Agent Office 处理。`
        : '有工作流正在等待你的回答，请打开 Agent Office 处理。'
    });
  }
  return limitNotificationCandidates(candidates, options.maxCandidates);
}

const NEEDS_YOU_NOTIFICATION_KINDS: Readonly<Record<string, NotificationKind>> = {
  permission: 'session_permission',
  gate: 'gate',
  workflow_ask: 'workflow_ask',
  dispatch_failed: 'waiting',
  dispatch_waiting: 'waiting'
};

const NEEDS_YOU_NOTIFICATION_TITLES: Readonly<Record<string, string>> = {
  permission: 'Agent Office：主会话等待审批',
  gate: 'Agent Office：新的 Gate 待处理',
  workflow_ask: 'Agent Office：工作流等待回答',
  dispatch_failed: 'Agent Office：Worker 失败',
  dispatch_waiting: 'Agent Office：Worker 正在等待处理'
};

export function collectNeedsYouNotificationCandidates(
  items: readonly NeedsYouItem[] | null | undefined,
  seenKeys: Iterable<string> | null | undefined = [],
  options: NotificationCollectionOptions = {}
): NotificationCandidate[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  if (seenKeys) {
    for (const raw of seenKeys) {
      if (typeof raw !== 'string') continue;
      const key = raw.trim();
      if (key) seen.add(key);
    }
  }
  const candidates: NotificationCandidate[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = trimmedText(item.id);
    const kind = trimmedText(item.kind);
    if (!id || !kind) continue;
    const key = `needs-you:${id}`;
    if (seen.has(key) || seen.has(id)) continue;
    const notificationKind = NEEDS_YOU_NOTIFICATION_KINDS[kind];
    if (!notificationKind) continue;
    const candidate: NotificationCandidate = {
      key,
      kind: notificationKind,
      title: NEEDS_YOU_NOTIFICATION_TITLES[kind] || 'Agent Office：新的待处理事项',
      body: NOTIFICATION_BODY
    };
    if (kind === 'permission' && isRecord(item.deepLink)) {
      const sessionId = trimmedText(item.deepLink.sessionId);
      if (sessionId) candidate.sessionId = sessionId;
    }
    candidates.push(candidate);
  }
  return limitNotificationCandidates(candidates, options.maxCandidates);
}

function finiteEventSeq(value: unknown): number | null {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function orderedUniqueAgentEvents(events: readonly AgentEvent[] | null | undefined): AgentEvent[] {
  if (!Array.isArray(events)) return [];
  const bySeq = new Map<number, AgentEvent>();
  const withoutSeq: AgentEvent[] = [];
  for (const raw of events) {
    if (!isRecord(raw)) continue;
    const event = raw as AgentEvent;
    const seq = finiteEventSeq(event.seq);
    if (seq === null) withoutSeq.push(event);
    else bySeq.set(seq, event);
  }
  const ordered = Array.from(bySeq.entries())
    .sort(([left], [right]) => left - right)
    .map(([, event]) => event);
  return [...ordered, ...withoutSeq];
}

function pendingPermissionRequestIds(events: readonly AgentEvent[] | null | undefined): {
  requestIds: string[];
  hasPermissionLifecycle: boolean;
} {
  const pending = new Map<string, AgentEvent>();
  const resolved = new Set<string>();
  let hasPermissionLifecycle = false;
  for (const event of orderedUniqueAgentEvents(events)) {
    const type = trimmedText(event.type).toLowerCase();
    const requestId = trimmedText(event.requestId);
    if (type === 'permission_resolved') {
      if (!requestId) continue;
      hasPermissionLifecycle = true;
      resolved.add(requestId);
      pending.delete(requestId);
      continue;
    }
    if (type !== 'permission_request' || !requestId) continue;
    hasPermissionLifecycle = true;
    if (resolved.has(requestId) || pending.has(requestId)) continue;
    pending.set(requestId, event);
  }
  return { requestIds: Array.from(pending.keys()), hasPermissionLifecycle };
}

export function collectMainSessionNotificationCandidates(
  session: AgentSessionSummary | null | undefined,
  events: readonly AgentEvent[] | null | undefined = [],
  options: NotificationCollectionOptions = {}
): NotificationCandidate[] {
  if (!isRecord(session)) return [];
  const sessionId = trimmedText(session.id);
  if (!sessionId) return [];
  const status = trimmedText(session.status).toLowerCase();

  const activity = pendingPermissionRequestIds(events);
  const sessionLabel =
    sanitizeNotificationText(trimmedText(session.title), MAX_NOTIFICATION_LABEL_LENGTH) ||
    sanitizeNotificationText(trimmedText(session.agentName), MAX_NOTIFICATION_LABEL_LENGTH);
  const body = sessionLabel
    ? `主会话「${sessionLabel}」正在等待审批或权限确认，请打开 Agent Office 处理。`
    : '有主会话正在等待审批或权限确认，请打开 Agent Office 处理。';
  const candidates: NotificationCandidate[] = [];

  for (const requestId of activity.requestIds) {
    candidates.push({
      key: `session-permission:${sessionId}:${requestId}`,
      kind: 'session_permission',
      title: 'Agent Office：主会话等待审批',
      body,
      sessionId
    });
  }

  if (!candidates.length && status === 'waiting_permission' && !activity.hasPermissionLifecycle) {
    candidates.push({
      key: `session-permission:${sessionId}:status`,
      kind: 'session_permission',
      title: 'Agent Office：主会话等待审批',
      body,
      sessionId
    });
  }

  return limitNotificationCandidates(candidates, options.maxCandidates);
}

function sessionEventsFor(
  source: LocalNotificationSnapshot['sessionEvents'],
  sessionId: string
): readonly AgentEvent[] {
  if (!source || !sessionId) return [];
  if (source instanceof Map) {
    const events = source.get(sessionId);
    return Array.isArray(events) ? events : [];
  }
  if (!isRecord(source)) return [];
  const events = source[sessionId];
  return Array.isArray(events) ? events : [];
}

export function collectAllLocalNotificationCandidates(
  snapshot: LocalNotificationSnapshot | null | undefined
): NotificationCandidate[] {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const limit = normalizeCandidateLimit(snapshot.maxCandidates, MAX_LOCAL_NOTIFICATION_CANDIDATES);
  if (limit === 0) return [];

  const basic = collectLocalNotificationCandidates(snapshot.transcript ?? null, {
    maxCandidates: limit
  });
  const workflow = collectWorkflowAskNotificationCandidates(snapshot.workflowAsks ?? null, {
    maxCandidates: limit
  });
  const sessions = Array.isArray(snapshot.mainSessions) ? snapshot.mainSessions : [];
  const sessionCandidates = sessions.flatMap((session) =>
    collectMainSessionNotificationCandidates(
      session,
      sessionEventsFor(snapshot.sessionEvents, trimmedText(session?.id)),
      { maxCandidates: limit }
    )
  );

  return limitNotificationCandidates([...basic, ...workflow, ...sessionCandidates], limit);
}

export function dispatchLocalNotifications(
  candidates: NotificationCandidate[],
  options: NotificationDispatchOptions
): NotificationDispatchResult {
  const policy = options.background
    ? canSendBackgroundNotification({
        ...options.background,
        enabled: options.enabled,
        permission: options.permission
      })
    : canDeliverLocalNotification({
        enabled: options.enabled,
        permission: options.permission,
        visibilityState: options.visibilityState
      });
  const seen = new Set(
    Array.from(options.seenKeys)
      .map((key) => key.trim())
      .filter(Boolean)
  );
  if (!policy.allowed) {
    return {
      allowed: false,
      reason: policy.reason,
      delivered: [],
      skipped: [],
      seenKeys: Array.from(seen)
    };
  }
  const api =
    options.notificationApi === undefined ? getBrowserNotificationApi() : options.notificationApi;
  if (!api) {
    return {
      allowed: false,
      reason: 'unsupported',
      delivered: [],
      skipped: [],
      seenKeys: Array.from(seen)
    };
  }
  const maxDeliveries = normalizeCandidateLimit(
    options.maxDeliveries,
    MAX_LOCAL_NOTIFICATION_CANDIDATES
  );
  const delivered: string[] = [];
  const skipped: string[] = [];
  for (const candidate of candidates) {
    const key = trimmedText(candidate?.key);
    if (!key || seen.has(key)) {
      skipped.push(key);
      continue;
    }
    if (delivered.length >= maxDeliveries) {
      skipped.push(key);
      continue;
    }
    try {
      const title =
        sanitizeNotificationText(candidate.title, MAX_NOTIFICATION_TITLE_LENGTH) || 'Agent Office';
      const body =
        sanitizeNotificationText(candidate.body, MAX_NOTIFICATION_BODY_LENGTH) || NOTIFICATION_BODY;
      const notification = new api(title, {
        body,
        tag: key
      });
      notification.onclick = () => {
        try {
          notification.close?.();
        } catch {
          // Closing a browser notification is best effort.
        }
        if (typeof window !== 'undefined') window.focus();
        if (options.onClick) {
          try {
            options.onClick(candidate.key === key ? candidate : { ...candidate, key });
          } catch {
            // Navigation callbacks must not break notification cleanup.
          }
        }
      };
      seen.add(key);
      delivered.push(key);
    } catch {
      skipped.push(key);
    }
  }
  return {
    allowed: true,
    reason: '',
    delivered,
    skipped,
    seenKeys: Array.from(seen).slice(-MAX_SEEN_NOTIFICATION_KEYS)
  };
}
