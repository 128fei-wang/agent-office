import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript } from '../api/types';
import {
  canDeliverLocalNotification,
  collectLocalNotificationCandidates,
  dispatchLocalNotifications,
  getNotificationPermission,
  loadNotificationEnabled,
  loadSeenNotificationKeys,
  LOCAL_NOTIFICATION_PREFERENCE_KEY,
  LOCAL_NOTIFICATION_SEEN_KEY,
  requestNotificationPermission,
  saveNotificationEnabled,
  saveSeenNotificationKeys,
  type NotificationConstructorLike,
  type NotificationLike
} from './notifications';

class FakeNotification implements NotificationLike {
  static permission = 'granted';
  static requestPermission = vi.fn(async () => 'granted');
  static instances: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  title: string;
  options?: NotificationOptions;

  constructor(title: string, options?: NotificationOptions) {
    this.title = title;
    this.options = options;
    FakeNotification.instances.push(this);
  }
}

beforeEach(() => {
  window.localStorage.clear();
  FakeNotification.instances = [];
  FakeNotification.permission = 'granted';
  FakeNotification.requestPermission.mockReset().mockResolvedValue('granted');
  vi.restoreAllMocks();
});

describe('local notification preferences and permissions', () => {
  it('defaults off, persists only explicit opt-in, and tolerates corrupt storage', () => {
    expect(loadNotificationEnabled()).toBe(false);
    expect(saveNotificationEnabled(true)).toBe(true);
    expect(loadNotificationEnabled()).toBe(true);
    expect(saveNotificationEnabled(false)).toBe(true);
    expect(loadNotificationEnabled()).toBe(false);

    window.localStorage.setItem(LOCAL_NOTIFICATION_PREFERENCE_KEY, '{broken');
    expect(loadNotificationEnabled()).toBe(false);
    window.localStorage.setItem(LOCAL_NOTIFICATION_PREFERENCE_KEY, 'true');
    expect(loadNotificationEnabled()).toBe(false);
    expect(
      saveNotificationEnabled(true, {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota');
        }
      })
    ).toBe(false);
  });

  it('normalizes permission and only requests when permission is still default', async () => {
    expect(getNotificationPermission(null)).toBe('unsupported');
    expect(await requestNotificationPermission(null)).toBe('unsupported');
    const defaultApi = {
      permission: 'default',
      requestPermission: vi.fn(async () => 'granted')
    } as unknown as NotificationConstructorLike;
    expect(getNotificationPermission(defaultApi)).toBe('default');
    expect(await requestNotificationPermission(defaultApi)).toBe('granted');
    expect(defaultApi.requestPermission).toHaveBeenCalledTimes(1);

    const deniedApi = {
      permission: 'denied',
      requestPermission: vi.fn(async () => 'granted')
    } as unknown as NotificationConstructorLike;
    expect(await requestNotificationPermission(deniedApi)).toBe('denied');
    expect(deniedApi.requestPermission).not.toHaveBeenCalled();

    const rejectedApi = {
      permission: 'default',
      requestPermission: vi.fn(async () => {
        throw new Error('blocked');
      })
    } as unknown as NotificationConstructorLike;
    expect(await requestNotificationPermission(rejectedApi)).toBe('default');
  });

  it('requires explicit enable, granted permission, and visible page', () => {
    expect(
      canDeliverLocalNotification({
        enabled: false,
        permission: 'granted',
        visibilityState: 'visible'
      })
    ).toEqual({ allowed: false, reason: 'disabled' });
    expect(
      canDeliverLocalNotification({
        enabled: true,
        permission: 'denied',
        visibilityState: 'visible'
      })
    ).toEqual({ allowed: false, reason: 'denied' });
    expect(
      canDeliverLocalNotification({
        enabled: true,
        permission: 'granted',
        visibilityState: 'hidden'
      })
    ).toEqual({ allowed: false, reason: 'hidden' });
    expect(
      canDeliverLocalNotification({
        enabled: true,
        permission: 'granted',
        visibilityState: 'visible'
      })
    ).toEqual({ allowed: true, reason: '' });
  });
});

describe('local notification candidates and delivery', () => {
  const transcript: Transcript = {
    run: { id: 'run-notify' },
    gates: [
      {
        id: 'gate-1',
        dispatchId: 'worker-1',
        status: 'open',
        question: '包含敏感内容的 Gate 正文',
        createdAt: '2026-12-17T08:00:00Z'
      },
      {
        id: 'gate-resolved',
        status: 'resolved',
        resolution: 'ok'
      }
    ],
    workers: [
      {
        id: 'worker-1',
        status: 'waiting',
        observation: { waitingOnHuman: true, gateId: 'gate-1' }
      },
      {
        id: 'worker-2',
        status: 'waiting',
        observation: { waitingOnHuman: true }
      }
    ]
  };

  it('collects open gates and unlinked waiting workers without leaking question text', () => {
    const candidates = collectLocalNotificationCandidates(transcript);
    expect(candidates.map((item) => item.key)).toEqual(['gate:gate-1', 'waiting:worker-2']);
    expect(JSON.stringify(candidates)).not.toContain('敏感内容');
  });

  it('delivers only unseen candidates, deduplicates persisted keys, and respects denial', () => {
    const candidates = collectLocalNotificationCandidates(transcript);
    FakeNotification.permission = 'granted';
    const denied = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'denied',
      visibilityState: 'visible',
      seenKeys: [],
      notificationApi: FakeNotification
    });
    expect(denied.delivered).toEqual([]);
    expect(FakeNotification.instances).toHaveLength(0);

    const first = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      seenKeys: [],
      notificationApi: FakeNotification
    });
    expect(first.delivered).toEqual(['gate:gate-1', 'waiting:worker-2']);
    expect(FakeNotification.instances).toHaveLength(2);
    expect(FakeNotification.instances[0].options).toMatchObject({
      tag: 'gate:gate-1'
    });

    const second = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      seenKeys: first.seenKeys,
      notificationApi: FakeNotification
    });
    expect(second.delivered).toEqual([]);
    expect(second.skipped).toEqual(['gate:gate-1', 'waiting:worker-2']);
    expect(FakeNotification.instances).toHaveLength(2);

    expect(saveSeenNotificationKeys(first.seenKeys)).toBe(true);
    expect(loadSeenNotificationKeys()).toEqual(new Set(first.seenKeys));
    window.localStorage.setItem(LOCAL_NOTIFICATION_SEEN_KEY, '{broken');
    expect(loadSeenNotificationKeys()).toEqual(new Set());
  });

  it('does not mark failed browser notifications as seen and focuses on click', () => {
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    let shouldThrow = true;
    const FailingNotification = function Notification() {
      if (shouldThrow) throw new Error('denied');
      return new FakeNotification('x', {});
    } as unknown as NotificationConstructorLike;
    Object.defineProperty(FailingNotification, 'permission', { value: 'granted' });
    const candidates = [{ key: 'gate:1', kind: 'gate' as const, title: 'T', body: 'B' }];
    const failed = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      seenKeys: [],
      notificationApi: FailingNotification
    });
    expect(failed.delivered).toEqual([]);
    expect(failed.seenKeys).toEqual([]);

    shouldThrow = false;
    const delivered = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      seenKeys: [],
      notificationApi: FailingNotification
    });
    expect(delivered.delivered).toEqual(['gate:1']);
    const notification = FakeNotification.instances[0];
    notification.onclick?.();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(notification.close).toHaveBeenCalledTimes(1);
  });
});
