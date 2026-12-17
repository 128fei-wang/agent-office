import { beforeEach, describe, expect, it } from 'vitest';
import {
  enqueueOfflineItem,
  loadOfflineQueue,
  MAX_OFFLINE_MESSAGE_TEXT_LENGTH,
  MAX_OFFLINE_QUEUE_ITEMS_PER_RUN,
  OFFLINE_SEND_QUEUE_STORAGE_KEY,
  offlineQueueItemToInput,
  readOfflineQueue,
  removeOfflineItem
} from './offlineQueue';

beforeEach(() => {
  window.localStorage.clear();
});

describe('offline send queue', () => {
  it('persists per-run items, sanitizes fields, and deduplicates requestId', () => {
    const first = enqueueOfflineItem(
      'run-a',
      {
        text: '  离线消息  ',
        target: 'dispatch-1',
        mode: 'queue',
        priority: 'high',
        requestId: 'offline-1'
      },
      undefined,
      100
    );
    expect(first.ok).toBe(true);
    expect(first.item).toMatchObject({
      runId: 'run-a',
      requestId: 'offline-1',
      text: '离线消息',
      target: 'dispatch-1',
      mode: 'queue',
      priority: 'high'
    });
    const duplicate = enqueueOfflineItem(
      'run-a',
      { text: '重复', requestId: 'offline-1' },
      undefined,
      200
    );
    expect(duplicate).toMatchObject({ ok: true, existing: true });
    expect(loadOfflineQueue('run-a')).toHaveLength(1);

    const routed = enqueueOfflineItem(
      'run-a',
      {
        text: '群发消息',
        target: 'ignored',
        route: ' @all ',
        requestId: 'offline-2'
      },
      undefined,
      300
    );
    expect(routed.item).toMatchObject({ route: '@all' });
    expect(routed.item?.target).toBeUndefined();
    expect(offlineQueueItemToInput(loadOfflineQueue('run-a')[1])).toMatchObject({
      text: '群发消息',
      route: '@all',
      requestId: 'offline-2'
    });
    expect(loadOfflineQueue('run-b')).toEqual([]);
  });

  it('bounds items and text, tolerates corrupt data, and recovers on removal', () => {
    for (let index = 0; index < MAX_OFFLINE_QUEUE_ITEMS_PER_RUN; index += 1) {
      expect(
        enqueueOfflineItem(
          'run-bounded',
          { text: 'x'.repeat(MAX_OFFLINE_MESSAGE_TEXT_LENGTH + 200), requestId: `id-${index}` },
          undefined,
          index
        ).ok
      ).toBe(true);
    }
    const full = enqueueOfflineItem('run-bounded', {
      text: 'overflow',
      requestId: 'overflow'
    });
    expect(full).toEqual({ ok: false, error: 'queue_full' });
    const stored = loadOfflineQueue('run-bounded');
    expect(stored).toHaveLength(MAX_OFFLINE_QUEUE_ITEMS_PER_RUN);
    expect(stored[0].text).toHaveLength(MAX_OFFLINE_MESSAGE_TEXT_LENGTH);

    expect(removeOfflineItem('run-bounded', 'id-0')).toBe(true);
    expect(loadOfflineQueue('run-bounded')).toHaveLength(MAX_OFFLINE_QUEUE_ITEMS_PER_RUN - 1);
    for (let index = 1; index < MAX_OFFLINE_QUEUE_ITEMS_PER_RUN; index += 1) {
      removeOfflineItem('run-bounded', `id-${index}`);
    }
    expect(readOfflineQueue()).toEqual({});

    window.localStorage.setItem(OFFLINE_SEND_QUEUE_STORAGE_KEY, '{broken');
    expect(readOfflineQueue()).toEqual({});
    window.localStorage.setItem(
      OFFLINE_SEND_QUEUE_STORAGE_KEY,
      JSON.stringify({
        'run-c': [
          null,
          { requestId: 'good', text: '恢复', createdAt: 1 },
          { requestId: 'good', text: '重复', createdAt: 2 },
          { requestId: 'empty', text: '  ', createdAt: 3 }
        ],
        __proto__: [{ text: 'blocked', requestId: 'bad' }]
      })
    );
    expect(loadOfflineQueue('run-c')).toEqual([
      expect.objectContaining({ requestId: 'good', text: '恢复', target: 'coordinator' })
    ]);
  });

  it('reports storage unavailability without throwing', () => {
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      }
    };
    const result = enqueueOfflineItem('run-x', { text: 'hello' }, throwing, 1);
    expect(result).toEqual({ ok: false, error: 'storage_unavailable' });
  });
});
