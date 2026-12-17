import type { Transcript } from '../api/types';
import { collectAttention, findLinkedOpenGate } from '../components/needsyou/attention';

export const LOCAL_NOTIFICATION_PREFERENCE_KEY = 'agent-office.local-notifications.enabled.v1';
export const LOCAL_NOTIFICATION_SEEN_KEY = 'agent-office.local-notifications.seen.v1';
export const MAX_SEEN_NOTIFICATION_KEYS = 200;
export const NOTIFICATION_BODY = '有新的待处理事项，请打开 Agent Office 处理。';

export type LocalNotificationPermission = 'unsupported' | 'default' | 'granted' | 'denied';

export interface LocalNotificationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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
  kind: 'gate' | 'waiting';
  title: string;
  body: string;
}

export interface NotificationDeliveryPolicy {
  allowed: boolean;
  reason: 'disabled' | 'unsupported' | 'denied' | 'permission_pending' | 'hidden' | '';
}

export interface NotificationDispatchResult {
  allowed: boolean;
  reason: NotificationDeliveryPolicy['reason'];
  delivered: string[];
  skipped: string[];
  seenKeys: string[];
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

export function collectLocalNotificationCandidates(
  transcript: Transcript | null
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
  return candidates;
}

export function dispatchLocalNotifications(
  candidates: NotificationCandidate[],
  options: {
    enabled: boolean;
    permission: LocalNotificationPermission;
    visibilityState: string;
    seenKeys: Iterable<string>;
    notificationApi?: NotificationConstructorLike | null;
  }
): NotificationDispatchResult {
  const policy = canDeliverLocalNotification({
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
  const delivered: string[] = [];
  const skipped: string[] = [];
  for (const candidate of candidates) {
    if (!candidate.key || seen.has(candidate.key)) {
      skipped.push(candidate.key);
      continue;
    }
    try {
      const notification = new api(candidate.title, {
        body: candidate.body,
        tag: candidate.key
      });
      notification.onclick = () => {
        try {
          notification.close?.();
        } catch {
          // Closing a browser notification is best effort.
        }
        if (typeof window !== 'undefined') window.focus();
      };
      seen.add(candidate.key);
      delivered.push(candidate.key);
    } catch {
      skipped.push(candidate.key);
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
