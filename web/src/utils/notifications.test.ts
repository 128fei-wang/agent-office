import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentEvent,
  AgentSessionSummary,
  NeedsYouItem,
  Transcript,
  WorkflowAsk
} from '../api/types';
import {
  canDeliverLocalNotification,
  canSendBackgroundNotification,
  collectAllLocalNotificationCandidates,
  collectLocalNotificationCandidates,
  collectMainSessionNotificationCandidates,
  collectNeedsYouNotificationCandidates,
  collectWorkflowAskNotificationCandidates,
  dispatchLocalNotifications,
  getNotificationPermission,
  isWindowBackgrounded,
  limitNotificationCandidates,
  loadNeedsYouMuted,
  loadNeedsYouSeenIds,
  loadNotificationEnabled,
  loadSeenNotificationKeys,
  MAX_LOCAL_NOTIFICATION_CANDIDATES,
  MAX_NEEDS_YOU_SEEN_IDS,
  LOCAL_NOTIFICATION_PREFERENCE_KEY,
  LOCAL_NOTIFICATION_SEEN_KEY,
  NEEDS_YOU_MUTE_KEY,
  NEEDS_YOU_SEEN_KEY,
  requestNotificationPermission,
  sanitizeNotificationText,
  saveNeedsYouMuted,
  saveNeedsYouSeenIds,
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

function makeSession(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'session-1',
    workspaceId: 'workspace-1',
    title: '修复登录审批',
    agentKind: 'codex',
    agentName: 'Codex',
    permissionMode: 'auto-edits',
    status: 'waiting_permission',
    lastSeq: 6,
    createdAt: '2026-12-17T08:00:00Z',
    updatedAt: '2026-12-17T08:01:00Z',
    ...overrides
  };
}

function makeAsk(overrides: Partial<WorkflowAsk> = {}): WorkflowAsk {
  return {
    id: 'ask-1',
    runId: 'workflow-run-1',
    workflowId: 'workflow-1',
    workflowName: '发布检查',
    stepId: 'confirm',
    question: '是否继续发布？',
    status: 'pending',
    createdAt: '2026-12-17T08:00:00Z',
    ...overrides
  };
}

function makeSessionEvent(
  seq: number,
  type: string,
  details: Record<string, unknown> = {}
): AgentEvent {
  return {
    seq,
    ts: `2026-12-17T08:00:0${seq}Z`,
    type,
    ...details
  };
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

describe('local notification quality boundaries', () => {
  it('sanitizes secrets and controls, then truncates labels without overflowing the budget', () => {
    const fakeSk = ['sk', 'abcdefgh12345678'].join('-');
    const raw = [
      '发布 Authorization: Bearer abcdef123456',
      'token=super-secret',
      fakeSk,
      'owner@example.com',
      '很长的标题'.repeat(30)
    ].join('\n');
    const safe = sanitizeNotificationText(raw, 32);

    expect(Array.from(safe).length).toBeLessThanOrEqual(32);
    expect(safe.endsWith('…')).toBe(true);
    expect(safe).not.toContain('abcdef123456');
    expect(safe).not.toContain('super-secret');
    expect(safe).not.toContain(fakeSk);
    expect(safe).not.toContain('owner@example.com');
    expect(safe).not.toContain('\n');
    expect(sanitizeNotificationText('a\n b\t c', 20)).toBe('a b c');
    expect(sanitizeNotificationText(null)).toBe('');
    expect(sanitizeNotificationText('abc', 0)).toBe('');
  });

  it('deduplicates candidates, applies explicit limits, and defaults to the candidate budget', () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      key: `gate:${index}`,
      kind: 'gate' as const,
      title: 'Agent Office',
      body: '待处理事项'
    }));

    expect(limitNotificationCandidates(many)).toHaveLength(MAX_LOCAL_NOTIFICATION_CANDIDATES);
    expect(limitNotificationCandidates(many, 3).map((item) => item.key)).toEqual([
      'gate:0',
      'gate:1',
      'gate:2'
    ]);
    expect(
      limitNotificationCandidates(
        [many[0], many[0], { ...many[1], key: ' gate:1 ' }, many[2]],
        2
      ).map((item) => item.key)
    ).toEqual(['gate:0', 'gate:1']);
    expect(limitNotificationCandidates(many, 0)).toEqual([]);
  });

  it('collects only pending workflow asks, deduplicates ids, and never leaks questions or secrets', () => {
    const pending = makeAsk({
      workflowName: '发布 token=workflow-secret',
      question: '敏感问题：是否公开密钥？'
    });
    const asks: WorkflowAsk[] = [
      pending,
      pending,
      makeAsk({
        id: 'ask-resolved',
        status: 'resolved',
        answer: '同意',
        resolvedAt: '2026-12-17T08:02:00Z'
      }),
      makeAsk({ id: 'ask-expired', status: 'expired', expiredAt: '2026-12-17T08:03:00Z' }),
      makeAsk({ id: 'ask-answered', status: 'pending', answer: '已回答' }),
      makeAsk({ id: '', status: 'pending' }),
      makeAsk({ id: 'ask-2', workflowName: '', workflowId: 'workflow-2' })
    ];

    const candidates = collectWorkflowAskNotificationCandidates({ asks });
    expect(candidates.map((item) => item.key)).toEqual([
      'workflow-ask:ask-1',
      'workflow-ask:ask-2'
    ]);
    expect(candidates[0]).toMatchObject({
      kind: 'workflow_ask',
      title: 'Agent Office：工作流等待回答'
    });
    expect(candidates[0].body).toContain('[redacted]');
    expect(candidates[1].body).toContain('workflow-2');
    expect(JSON.stringify(candidates)).not.toContain('敏感问题');
    expect(JSON.stringify(candidates)).not.toContain('workflow-secret');
    expect(collectWorkflowAskNotificationCandidates(asks, { maxCandidates: 1 })).toHaveLength(1);
    expect(collectWorkflowAskNotificationCandidates(null)).toEqual([]);
    expect(collectWorkflowAskNotificationCandidates({ asks: null })).toEqual([]);
  });

  it('filters resolved or duplicate approval events and keeps only pending permission requests', () => {
    const session = makeSession({
      title: '修复 token=session-secret 审批'
    });
    const events: AgentEvent[] = [
      makeSessionEvent(1, 'permission_request', {
        requestId: 'perm-1',
        toolName: 'Bash',
        input: { command: 'curl token=command-secret' },
        description: '敏感描述'
      }),
      makeSessionEvent(2, 'permission_request', {
        requestId: 'perm-2',
        toolName: 'Edit',
        input: { file_path: '/secret/path' }
      }),
      makeSessionEvent(3, 'permission_request', { requestId: 'perm-3' }),
      makeSessionEvent(4, 'permission_resolved', {
        requestId: 'perm-1',
        decision: 'allow'
      }),
      makeSessionEvent(5, 'permission_resolved', {
        requestId: 'perm-3',
        decision: 'deny'
      }),
      makeSessionEvent(6, 'permission_request', { requestId: 'perm-2' }),
      makeSessionEvent(6, 'permission_request', { requestId: 'perm-2' })
    ];

    const candidates = collectMainSessionNotificationCandidates(session, events);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      key: 'session-permission:session-1:perm-2',
      kind: 'session_permission',
      title: 'Agent Office：主会话等待审批',
      sessionId: 'session-1'
    });
    expect(JSON.stringify(candidates)).not.toContain('command-secret');
    expect(JSON.stringify(candidates)).not.toContain('敏感描述');
    expect(JSON.stringify(candidates)).not.toContain('/secret/path');
    expect(JSON.stringify(candidates)).not.toContain('session-secret');

    const allResolved = events.filter((event) => event.seq !== 2 && event.seq !== 6);
    expect(
      collectMainSessionNotificationCandidates(
        makeSession({ status: 'waiting_permission' }),
        allResolved
      )
    ).toEqual([]);
  });

  it('falls back to waiting status without lifecycle evidence and respects pending events and empty inputs', () => {
    const waiting = makeSession({ status: 'waiting_permission' });
    expect(collectMainSessionNotificationCandidates(waiting, [])).toEqual([
      expect.objectContaining({
        key: 'session-permission:session-1:status',
        sessionId: 'session-1',
        kind: 'session_permission'
      })
    ]);
    expect(
      collectMainSessionNotificationCandidates(makeSession({ status: 'running' }), [])
    ).toEqual([]);
    expect(
      collectMainSessionNotificationCandidates(makeSession({ status: 'running' }), [
        makeSessionEvent(1, 'permission_request', { requestId: 'perm-1' })
      ])
    ).toEqual([
      expect.objectContaining({
        key: 'session-permission:session-1:perm-1',
        sessionId: 'session-1'
      })
    ]);
    expect(collectMainSessionNotificationCandidates(null, [])).toEqual([]);
    expect(collectMainSessionNotificationCandidates(makeSession({ id: '' }), [])).toEqual([]);

    const multiple = [
      makeSessionEvent(1, 'permission_request', { requestId: 'perm-1' }),
      makeSessionEvent(2, 'permission_request', { requestId: 'perm-2' })
    ];
    expect(
      collectMainSessionNotificationCandidates(waiting, multiple, { maxCandidates: 1 })
    ).toHaveLength(1);
  });

  it('aggregates all sources with deterministic priority and a shared candidate budget', () => {
    const transcript: Transcript = {
      run: { id: 'run-all' },
      gates: [{ id: 'gate-1', status: 'open' }]
    };
    const ask = makeAsk({ id: 'ask-all' });
    const session = makeSession({ id: 'session-all' });
    const sessionEvents = new Map<string, AgentEvent[]>([
      ['session-all', [makeSessionEvent(1, 'permission_request', { requestId: 'perm-all' })]]
    ]);

    const candidates = collectAllLocalNotificationCandidates({
      transcript,
      workflowAsks: { asks: [ask] },
      mainSessions: [session],
      sessionEvents,
      maxCandidates: 3
    });
    expect(candidates.map((item) => item.key)).toEqual([
      'gate:gate-1',
      'workflow-ask:ask-all',
      'session-permission:session-all:perm-all'
    ]);
    expect(
      collectAllLocalNotificationCandidates({
        transcript,
        workflowAsks: { asks: [ask] },
        mainSessions: [session],
        sessionEvents,
        maxCandidates: 2
      }).map((item) => item.key)
    ).toEqual(['gate:gate-1', 'workflow-ask:ask-all']);
    expect(
      collectAllLocalNotificationCandidates({
        mainSessions: [session],
        sessionEvents: {
          'session-all': [makeSessionEvent(1, 'permission_request', { requestId: 'perm-all' })]
        }
      }).map((item) => item.key)
    ).toEqual(['session-permission:session-all:perm-all']);
    expect(collectAllLocalNotificationCandidates(null)).toEqual([]);
    expect(collectAllLocalNotificationCandidates({ maxCandidates: 0 })).toEqual([]);
  });

  it('caps App notification candidates at five while preserving main-session targets', () => {
    const transcript: Transcript = {
      run: { id: 'run-cap' },
      gates: [
        { id: 'gate-cap-1', status: 'open' },
        { id: 'gate-cap-2', status: 'open' }
      ]
    };
    const sessions = Array.from({ length: 5 }, (_, index) =>
      makeSession({
        id: `session-cap-${index + 1}`,
        title: `待审批会话 ${index + 1}`,
        status: 'waiting_permission'
      })
    );

    const candidates = collectAllLocalNotificationCandidates({
      transcript,
      mainSessions: sessions,
      sessionEvents: {},
      maxCandidates: 5
    });

    expect(candidates).toHaveLength(5);
    expect(candidates.map((item) => item.key)).toEqual([
      'gate:gate-cap-1',
      'gate:gate-cap-2',
      'session-permission:session-cap-1:status',
      'session-permission:session-cap-2:status',
      'session-permission:session-cap-3:status'
    ]);
    expect(candidates.slice(2).map((item) => item.sessionId)).toEqual([
      'session-cap-1',
      'session-cap-2',
      'session-cap-3'
    ]);
  });

  it('enforces delivery budgets and passes the clicked candidate target to the caller', () => {
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    const onClick = vi.fn();
    const candidates = [
      {
        key: 'session-permission:session-1:perm-1',
        kind: 'session_permission' as const,
        title: 'Agent Office：主会话等待审批',
        body: '请处理审批',
        sessionId: 'session-1'
      },
      {
        key: 'workflow-ask:ask-1',
        kind: 'workflow_ask' as const,
        title: 'Agent Office：工作流等待回答',
        body: '请回答问题'
      }
    ];

    const first = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      seenKeys: [],
      notificationApi: FakeNotification,
      maxDeliveries: 1,
      onClick
    });
    expect(first.delivered).toEqual(['session-permission:session-1:perm-1']);
    expect(first.skipped).toEqual(['workflow-ask:ask-1']);
    expect(FakeNotification.instances).toHaveLength(1);

    FakeNotification.instances[0].onclick?.();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'session-permission:session-1:perm-1',
        sessionId: 'session-1'
      })
    );

    const second = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      seenKeys: first.seenKeys,
      notificationApi: FakeNotification,
      maxDeliveries: 1
    });
    expect(second.delivered).toEqual(['workflow-ask:ask-1']);
    expect(second.seenKeys).toEqual(['session-permission:session-1:perm-1', 'workflow-ask:ask-1']);
  });
});

function makeNeedsYouItem(overrides: Partial<NeedsYouItem> = {}): NeedsYouItem {
  return {
    id: 'permission:session-1:req-1',
    kind: 'permission',
    source: 'main_session',
    title: '主会话需要确认：Bash',
    detail: '敏感命令 token=needs-you-secret',
    actions: [{ id: 'open', label: '去处理' }],
    risk: 'medium',
    deepLink: { view: 'main', sessionId: 'session-1', requestId: 'req-1' },
    ...overrides
  };
}

describe('unified Needs You notification candidates', () => {
  it('maps every Needs You kind to a stable candidate key, notification kind, and no detail leak', () => {
    const items: NeedsYouItem[] = [
      makeNeedsYouItem(),
      makeNeedsYouItem({
        id: 'gate:gate-1',
        kind: 'gate',
        source: 'orchestration',
        title: 'Worker 提问：实现接口',
        deepLink: { view: 'worktrees', gateId: 'gate-1' }
      }),
      makeNeedsYouItem({
        id: 'dispatch_failed:disp-1',
        kind: 'dispatch_failed',
        source: 'orchestration',
        title: 'Worker 失败：实现接口',
        deepLink: { view: 'worktrees', dispatchId: 'disp-1' }
      }),
      makeNeedsYouItem({
        id: 'dispatch_waiting:disp-2',
        kind: 'dispatch_waiting',
        source: 'orchestration',
        title: 'Worker 等待：实现接口',
        deepLink: { view: 'worktrees', dispatchId: 'disp-2' }
      }),
      makeNeedsYouItem({
        id: 'workflow_ask:ask-1',
        kind: 'workflow_ask',
        source: 'workflows',
        title: '工作流需要回答：发布检查',
        deepLink: { view: 'workflows', stepId: 'approve' }
      })
    ];

    const candidates = collectNeedsYouNotificationCandidates(items);
    expect(candidates.map((item) => item.key)).toEqual([
      'needs-you:permission:session-1:req-1',
      'needs-you:gate:gate-1',
      'needs-you:dispatch_failed:disp-1',
      'needs-you:dispatch_waiting:disp-2',
      'needs-you:workflow_ask:ask-1'
    ]);
    expect(candidates.map((item) => item.kind)).toEqual([
      'session_permission',
      'gate',
      'waiting',
      'waiting',
      'workflow_ask'
    ]);
    expect(candidates[0].sessionId).toBe('session-1');
    expect(candidates[1].sessionId).toBeUndefined();
    expect(JSON.stringify(candidates)).not.toContain('needs-you-secret');
    expect(
      candidates.every((item) => item.body === '有新的待处理事项，请打开 Agent Office 处理。')
    ).toBe(true);
  });

  it('skips seen candidate keys and raw item ids, deduplicates, and enforces limits', () => {
    const items = [
      makeNeedsYouItem({ id: 'item-1', kind: 'gate' }),
      makeNeedsYouItem({ id: 'item-2', kind: 'gate' }),
      makeNeedsYouItem({ id: 'item-3', kind: 'gate' }),
      makeNeedsYouItem({ id: 'item-4', kind: 'gate' })
    ];

    expect(
      collectNeedsYouNotificationCandidates(items, ['needs-you:item-1', 'item-3']).map(
        (item) => item.key
      )
    ).toEqual(['needs-you:item-2', 'needs-you:item-4']);
    expect(
      collectNeedsYouNotificationCandidates([...items, items[1]], null, { maxCandidates: 2 }).map(
        (item) => item.key
      )
    ).toEqual(['needs-you:item-1', 'needs-you:item-2']);
    expect(collectNeedsYouNotificationCandidates(null)).toEqual([]);
    expect(collectNeedsYouNotificationCandidates(items, [], { maxCandidates: 0 })).toEqual([]);
    expect(
      collectNeedsYouNotificationCandidates([
        makeNeedsYouItem({ id: '', kind: 'gate' }),
        makeNeedsYouItem({ id: 'unknown-kind', kind: 'other' as NeedsYouItem['kind'] })
      ])
    ).toEqual([]);
  });
});

describe('notification focus and mute boundary', () => {
  it('detects background state and requires hidden or unfocused without mute', () => {
    expect(isWindowBackgrounded({ hidden: true })).toBe(true);
    expect(isWindowBackgrounded({ visibilityState: 'hidden' })).toBe(true);
    expect(isWindowBackgrounded({ hasFocus: false })).toBe(true);
    expect(
      isWindowBackgrounded({ hidden: false, visibilityState: 'visible', hasFocus: true })
    ).toBe(false);

    expect(
      canSendBackgroundNotification({ enabled: true, permission: 'granted', hasFocus: true })
    ).toEqual({ allowed: false, reason: 'focused' });
    expect(
      canSendBackgroundNotification({
        enabled: true,
        permission: 'granted',
        hasFocus: true,
        muted: true
      })
    ).toEqual({ allowed: false, reason: 'muted' });
    expect(
      canSendBackgroundNotification({ enabled: false, permission: 'granted', hidden: true })
    ).toEqual({ allowed: false, reason: 'disabled' });
    expect(
      canSendBackgroundNotification({ enabled: true, permission: 'denied', hidden: true })
    ).toEqual({ allowed: false, reason: 'denied' });
    expect(
      canSendBackgroundNotification({ enabled: true, permission: 'granted', hidden: true })
    ).toEqual({ allowed: true, reason: '' });
    expect(
      canSendBackgroundNotification({ enabled: true, permission: 'granted', hasFocus: false })
    ).toEqual({ allowed: true, reason: '' });
    expect(
      canSendBackgroundNotification({
        enabled: true,
        permission: 'granted',
        hidden: true,
        muted: true
      })
    ).toEqual({ allowed: false, reason: 'muted' });
  });

  it('delivers background notifications only when hidden/unfocused and unmuted, skipping seen keys', () => {
    const candidates = collectNeedsYouNotificationCandidates([
      makeNeedsYouItem({ id: 'perm-1', kind: 'permission' }),
      makeNeedsYouItem({ id: 'ask-1', kind: 'workflow_ask' })
    ]);

    const focused = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      background: { hidden: false, hasFocus: true, muted: false },
      seenKeys: [],
      notificationApi: FakeNotification
    });
    expect(focused.allowed).toBe(false);
    expect(focused.reason).toBe('focused');
    expect(FakeNotification.instances).toHaveLength(0);

    const muted = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'hidden',
      background: { hidden: true, hasFocus: false, muted: true },
      seenKeys: [],
      notificationApi: FakeNotification
    });
    expect(muted.allowed).toBe(false);
    expect(muted.reason).toBe('muted');
    expect(FakeNotification.instances).toHaveLength(0);

    const unfocused = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'visible',
      background: { hidden: false, hasFocus: false, muted: false },
      seenKeys: [],
      notificationApi: FakeNotification
    });
    expect(unfocused.allowed).toBe(true);
    expect(unfocused.delivered).toEqual(['needs-you:perm-1', 'needs-you:ask-1']);

    const seenAgain = dispatchLocalNotifications(candidates, {
      enabled: true,
      permission: 'granted',
      visibilityState: 'hidden',
      background: { hidden: true, hasFocus: false, muted: false },
      seenKeys: unfocused.seenKeys,
      notificationApi: FakeNotification
    });
    expect(seenAgain.delivered).toEqual([]);
    expect(seenAgain.skipped).toEqual(['needs-you:perm-1', 'needs-you:ask-1']);
  });

  it('persists Needs You seen ids (deduped, capped) and mute preference safely', () => {
    expect(loadNeedsYouSeenIds()).toEqual([]);
    const many = Array.from({ length: MAX_NEEDS_YOU_SEEN_IDS + 12 }, (_, index) => `item-${index}`);
    expect(saveNeedsYouSeenIds([...many, 'item-1', '  '])).toBe(true);
    const loaded = loadNeedsYouSeenIds();
    expect(loaded).toHaveLength(MAX_NEEDS_YOU_SEEN_IDS);
    expect(loaded[0]).toBe('item-12');
    expect(loaded[loaded.length - 1]).toBe(`item-${MAX_NEEDS_YOU_SEEN_IDS + 11}`);
    expect(window.localStorage.getItem(NEEDS_YOU_SEEN_KEY)).not.toBeNull();

    window.localStorage.setItem(NEEDS_YOU_SEEN_KEY, '{broken');
    expect(loadNeedsYouSeenIds()).toEqual([]);
    window.localStorage.setItem(NEEDS_YOU_SEEN_KEY, JSON.stringify({ not: 'array' }));
    expect(loadNeedsYouSeenIds()).toEqual([]);

    expect(loadNeedsYouMuted()).toBe(false);
    expect(saveNeedsYouMuted(true)).toBe(true);
    expect(window.localStorage.getItem(NEEDS_YOU_MUTE_KEY)).toBe('1');
    expect(loadNeedsYouMuted()).toBe(true);
    expect(saveNeedsYouMuted(false)).toBe(true);
    expect(loadNeedsYouMuted()).toBe(false);
    expect(window.localStorage.getItem(NEEDS_YOU_MUTE_KEY)).toBeNull();
    expect(
      saveNeedsYouMuted(true, {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota');
        }
      })
    ).toBe(false);
  });
});
