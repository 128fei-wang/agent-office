import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_POLL_MS,
  hasOpenPollingModal,
  HIDDEN_POLL_MS,
  IDLE_POLL_MS,
  isRunPollingActive,
  MODAL_POLL_MS,
  nextPollDelay,
  PollScheduler,
  type PollSchedulerContext
} from './polling';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('polling policies', () => {
  it('keeps lifecycle constants in the expected relative ranges', () => {
    expect(ACTIVE_POLL_MS).toBe(1500);
    expect(IDLE_POLL_MS).toBe(4000);
    expect(MODAL_POLL_MS).toBe(8000);
    expect(HIDDEN_POLL_MS).toBe(10000);
    expect(ACTIVE_POLL_MS).toBeLessThan(IDLE_POLL_MS);
    expect(IDLE_POLL_MS).toBeLessThan(MODAL_POLL_MS);
    expect(MODAL_POLL_MS).toBeLessThanOrEqual(HIDDEN_POLL_MS);
  });

  it('does not schedule while hidden, regardless of modal, busy, or active run', () => {
    expect(
      nextPollDelay({ hidden: true, modalOpen: true, busy: true, runActive: true })
    ).toBeNull();
    expect(
      nextPollDelay({ hidden: true, modalOpen: false, busy: false, runActive: false })
    ).toBeNull();
  });

  it('slows to modal cadence before considering busy or run activity', () => {
    expect(nextPollDelay({ hidden: false, modalOpen: true, busy: true, runActive: true })).toBe(
      MODAL_POLL_MS
    );
    expect(nextPollDelay({ hidden: false, modalOpen: true, busy: false, runActive: false })).toBe(
      MODAL_POLL_MS
    );
  });

  it('returns the active cadence for busy or active runs and waits longer for idle runs', () => {
    expect(nextPollDelay({ hidden: false, modalOpen: false, busy: true, runActive: false })).toBe(
      ACTIVE_POLL_MS
    );
    expect(nextPollDelay({ hidden: false, modalOpen: false, busy: false, runActive: true })).toBe(
      ACTIVE_POLL_MS
    );
    expect(nextPollDelay({ hidden: false, modalOpen: false, busy: false, runActive: false })).toBe(
      IDLE_POLL_MS
    );
  });

  it('classifies active, paused, terminal, and missing runs deterministically', () => {
    expect(isRunPollingActive(null)).toBe(false);
    expect(isRunPollingActive({ status: 'running', coordinatorStatus: 'idle' })).toBe(true);
    expect(isRunPollingActive({ status: 'starting' })).toBe(true);
    expect(isRunPollingActive({ coordinatorStatus: 'working' })).toBe(true);
    expect(isRunPollingActive({ status: 'idle', coordinatorStatus: 'waking' })).toBe(true);

    expect(isRunPollingActive({ status: 'paused', coordinatorStatus: 'working' })).toBe(false);
    expect(isRunPollingActive({ status: 'running', coordinatorStatus: 'paused' })).toBe(false);
    expect(isRunPollingActive({ status: 'running', auto: false })).toBe(false);
    expect(isRunPollingActive({ status: 'done' })).toBe(false);
    expect(isRunPollingActive({ status: 'completed' })).toBe(false);
    expect(isRunPollingActive({ status: 'failed' })).toBe(false);
    expect(isRunPollingActive({ status: 'stopped' })).toBe(false);
    expect(isRunPollingActive({ status: 'idle' })).toBe(false);
  });

  it('treats dialogs and overlays as modals but excludes the mobile sidebar drawer', () => {
    expect(hasOpenPollingModal({})).toBe(false);
    expect(hasOpenPollingModal({ sidebarOpen: true })).toBe(false);
    expect(hasOpenPollingModal({ newRunOpen: true })).toBe(true);
    expect(hasOpenPollingModal({ remoteOpen: true })).toBe(true);
    expect(hasOpenPollingModal({ mailboxOpen: true })).toBe(true);
    expect(hasOpenPollingModal({ inspectorOpen: true })).toBe(true);
    expect(hasOpenPollingModal({ needsYouOpen: true })).toBe(true);
    expect(hasOpenPollingModal({ commandPaletteOpen: true })).toBe(true);
  });
});

describe('PollScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function harness(initial: Partial<PollSchedulerContext> = {}) {
    const context: PollSchedulerContext = {
      hidden: false,
      modalOpen: false,
      runActive: true,
      ...initial
    };
    const refresh = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const scheduler = new PollScheduler({
      refresh,
      getContext: () => context,
      onError
    });
    return { context, refresh, onError, scheduler };
  }

  it('runs recursively at active cadence and never uses setInterval', async () => {
    const { refresh, scheduler } = harness();
    scheduler.start();

    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('uses idle cadence when no run is active', async () => {
    const { refresh, scheduler } = harness({ runActive: false });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(IDLE_POLL_MS - ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    scheduler.stop();
  });

  it('keeps refreshes single-flight and schedules the next one only after completion', async () => {
    const pending = deferred();
    const context: PollSchedulerContext = { hidden: false, modalOpen: false, runActive: true };
    let active = 0;
    let maximum = 0;
    const refresh = vi.fn(() => {
      active += 1;
      maximum = Math.max(maximum, active);
      return pending.promise.finally(() => {
        active -= 1;
      });
    });
    const scheduler = new PollScheduler({ refresh, getContext: () => context });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS * 5);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(maximum).toBe(1);

    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(maximum).toBe(1);
    scheduler.stop();
  });

  it('pauses hidden timers and immediately refreshes when explicitly resumed', async () => {
    const { context, refresh, scheduler } = harness({ hidden: true });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(HIDDEN_POLL_MS * 2);
    expect(refresh).not.toHaveBeenCalled();
    await scheduler.refreshNow();
    expect(refresh).not.toHaveBeenCalled();

    context.hidden = false;
    await scheduler.refreshNow();
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('slows while a modal is open, refreshes immediately on close, and resumes active cadence', async () => {
    const { context, refresh, scheduler } = harness();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS / 2);

    context.modalOpen = true;
    scheduler.notify();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MODAL_POLL_MS - ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    context.modalOpen = false;
    await scheduler.refreshNow();
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(3);
    scheduler.stop();
  });

  it('queues at most one immediate refresh while a request is still in flight', async () => {
    const pending = deferred();
    const refresh = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    const context: PollSchedulerContext = { hidden: false, modalOpen: false, runActive: true };
    const scheduler = new PollScheduler({ refresh, getContext: () => context });
    scheduler.start();

    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
    void scheduler.refreshNow();
    void scheduler.refreshNow();
    expect(refresh).toHaveBeenCalledTimes(1);

    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('reports refresh failures and keeps scheduling subsequent rounds', async () => {
    const { refresh, onError, scheduler } = harness();
    refresh.mockRejectedValueOnce(new Error('bridge offline')).mockResolvedValue(undefined);
    scheduler.start();

    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'bridge offline' }));
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });

  it('stops all scheduling on cleanup, even when an in-flight request later resolves', async () => {
    const pending = deferred();
    const { refresh, scheduler } = harness();
    refresh.mockReturnValueOnce(pending.promise);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    scheduler.stop();
    pending.resolve();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not overlap a restarted scheduler with a request from the previous run', async () => {
    const pending = deferred();
    const { refresh, scheduler } = harness();
    refresh.mockReturnValueOnce(pending.promise);
    scheduler.start();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(1);

    scheduler.stop();
    scheduler.start();
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(1);

    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(ACTIVE_POLL_MS);
    expect(refresh).toHaveBeenCalledTimes(2);
    scheduler.stop();
  });
});
