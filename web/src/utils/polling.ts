export const ACTIVE_POLL_MS = 1500;
export const IDLE_POLL_MS = 4000;
export const MODAL_POLL_MS = 8000;
export const HIDDEN_POLL_MS = 10000;

export type PollDelay = number | null;

export interface PollContext {
  hidden: boolean;
  modalOpen: boolean;
  busy: boolean;
  runActive: boolean;
}

export interface PollSchedulerContext {
  hidden: boolean;
  modalOpen: boolean;
  runActive: boolean;
}

export interface PollModalFlags {
  newRunOpen?: boolean;
  remoteOpen?: boolean;
  mailboxOpen?: boolean;
  inspectorOpen?: boolean;
  needsYouOpen?: boolean;
  commandPaletteOpen?: boolean;
  sidebarOpen?: boolean;
}

export interface PollRunLike {
  status?: string | null;
  coordinatorStatus?: string | null;
  auto?: boolean;
}

export interface PollSchedulerOptions {
  refresh: () => Promise<void> | void;
  getContext: () => PollSchedulerContext;
  onError?: (error: unknown) => void;
}

const INACTIVE_RUN_STATUSES = new Set(['paused', 'done', 'completed', 'failed', 'stopped']);
const ACTIVE_RUN_STATUSES = new Set(['running', 'starting', 'queued', 'dispatched', 'racing']);
const ACTIVE_COORDINATOR_STATUSES = new Set(['working', 'waking']);

export function isRunPollingActive(run: PollRunLike | null | undefined): boolean {
  if (!run) return false;
  if (run.auto === false) return false;

  const status = String(run.status ?? '')
    .trim()
    .toLowerCase();
  const coordinator = String(run.coordinatorStatus ?? '')
    .trim()
    .toLowerCase();

  if (INACTIVE_RUN_STATUSES.has(status) || coordinator === 'paused') return false;
  if (ACTIVE_COORDINATOR_STATUSES.has(coordinator)) return true;
  return ACTIVE_RUN_STATUSES.has(status);
}

export function hasOpenPollingModal(flags: PollModalFlags): boolean {
  return Boolean(
    flags.newRunOpen ||
    flags.remoteOpen ||
    flags.mailboxOpen ||
    flags.inspectorOpen ||
    flags.needsYouOpen ||
    flags.commandPaletteOpen
  );
}

/**
 * 返回下一轮轮询延迟；null 表示当前不调度定时器（页面隐藏）。
 * busy 返回 ACTIVE_POLL_MS 作为完成后的尽快检查提示，调度器本身仍严格单飞。
 */
export function nextPollDelay(context: PollContext): PollDelay {
  if (context.hidden) return null;
  if (context.modalOpen) return MODAL_POLL_MS;
  if (context.busy) return ACTIVE_POLL_MS;
  if (context.runActive) return ACTIVE_POLL_MS;
  return IDLE_POLL_MS;
}

/**
 * 单飞递归定时器：上一轮 refresh 完成前绝不启动下一轮，停止后不再调度。
 * 隐藏时取消定时器；显式 refreshNow() 用于可见恢复、弹窗关闭和手动刷新。
 */
export class PollScheduler {
  private readonly refresh: () => Promise<void> | void;
  private readonly getContext: () => PollSchedulerContext;
  private readonly onError?: (error: unknown) => void;
  private timer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private inFlight = false;
  private inFlightPromise: Promise<void> | null = null;
  private queuedRefresh = false;
  private started = false;
  private generation = 0;

  constructor(options: PollSchedulerOptions) {
    this.refresh = options.refresh;
    this.getContext = options.getContext;
    this.onError = options.onError;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.generation += 1;
    this.queuedRefresh = false;
    this.scheduleNext();
  }

  stop(): void {
    this.started = false;
    this.generation += 1;
    this.clearTimer();
    this.queuedRefresh = false;
  }

  notify(): void {
    if (!this.started) return;
    this.clearTimer();
    if (this.inFlight) return;
    this.scheduleNext();
  }

  refreshNow(): Promise<void> {
    if (!this.started) return Promise.resolve();
    this.clearTimer();
    if (this.getContext().hidden) return Promise.resolve();
    if (this.inFlight) {
      this.queuedRefresh = true;
      return this.inFlightPromise || Promise.resolve();
    }
    return this.runRefresh();
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    globalThis.clearTimeout(this.timer);
    this.timer = null;
  }

  private scheduleNext(): void {
    this.clearTimer();
    if (!this.started || this.inFlight) return;

    const context = this.getContext();
    const delay = nextPollDelay({ ...context, busy: this.inFlight });
    if (delay === null) return;

    const generation = this.generation;
    this.timer = globalThis.setTimeout(() => {
      this.timer = null;
      if (!this.started || generation !== this.generation) return;
      if (this.getContext().hidden || this.inFlight) return;
      void this.runRefresh();
    }, delay);
  }

  private runRefresh(): Promise<void> {
    if (!this.started) return Promise.resolve();
    if (this.inFlight) {
      this.queuedRefresh = true;
      return this.inFlightPromise || Promise.resolve();
    }

    this.clearTimer();
    this.inFlight = true;
    const generation = this.generation;

    let request: Promise<void>;
    try {
      request = Promise.resolve(this.refresh());
    } catch (error) {
      request = Promise.reject(error);
    }

    const settled = request
      .catch((error) => {
        if (this.started && generation === this.generation) {
          try {
            this.onError?.(error);
          } catch {
            // Error reporters must not break the polling lifecycle.
          }
        }
      })
      .finally(() => {
        this.inFlight = false;
        this.inFlightPromise = null;
        if (!this.started) return;
        if (generation !== this.generation) {
          if (!this.getContext().hidden) this.scheduleNext();
          return;
        }

        if (this.getContext().hidden) {
          this.queuedRefresh = false;
          return;
        }
        if (this.queuedRefresh) {
          this.queuedRefresh = false;
          void this.runRefresh();
          return;
        }
        this.scheduleNext();
      });

    this.inFlightPromise = settled;
    return settled;
  }
}
