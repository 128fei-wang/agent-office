import type { RunSummary } from '../../api/types';
import { coordinatorStatusLabel, statusLabel } from '../../utils/format';

export type StatusTone = 'running' | 'success' | 'warning' | 'danger' | 'idle';

export function displayRunTitle(run: RunSummary | null): string {
  if (!run) return 'Agent Office';
  const title = String(run.objective ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return title || '未命名运行';
}

const TERMINAL_RUN_STATUSES = new Set([
  'done',
  'completed',
  'failed',
  'stopped',
  'cancelled',
  'canceled',
  'removed'
]);

// Statuses that keep their own label even while a worker is still active
// (e.g. a paused run whose worker has not exited yet).
const ACTIVE_OVERRIDE_EXEMPT = new Set(['paused', 'review', 'blocked', 'racing']);

export function isRunSchedulingPaused(run: RunSummary | null | undefined): boolean {
  if (!run) return false;
  return run.status === 'paused' || run.auto === false;
}

export function runHasActiveWork(run: RunSummary | null | undefined): boolean {
  if (!run) return false;
  const status = String(run.status ?? '').toLowerCase();
  if (TERMINAL_RUN_STATUSES.has(status)) return false;
  return Number(run.activeCount ?? 0) > 0;
}

export function runStatusTone(run: RunSummary | null): StatusTone {
  if (!run) return 'idle';

  const status = String(run.status ?? '').toLowerCase();
  const coordinator = String(run.coordinatorStatus ?? '').toLowerCase();

  if (status === 'failed' || status === 'stopped') return 'danger';
  if (status === 'done' || status === 'completed') return 'success';
  if (coordinator === 'working' || coordinator === 'waking') return 'running';
  if (coordinator === 'paused') return 'warning';
  if (coordinator === 'done') return 'success';
  if (runHasActiveWork(run) && !ACTIVE_OVERRIDE_EXEMPT.has(status)) return 'running';
  if (
    Number(run.reviewCount ?? 0) > 0 &&
    !TERMINAL_RUN_STATUSES.has(status) &&
    !ACTIVE_OVERRIDE_EXEMPT.has(status)
  ) {
    return 'warning';
  }
  if (status === 'running') return coordinator === 'idle' ? 'idle' : 'running';
  if (status === 'starting' || status === 'dispatched' || status === 'queued') return 'running';
  if (status === 'paused' || status === 'review' || status === 'blocked' || status === 'racing') {
    return 'warning';
  }
  return 'idle';
}

export function runStatusText(run: RunSummary | null): string {
  if (!run) return statusLabel();
  const status = String(run.status ?? '').toLowerCase();
  if (!status) return coordinatorStatusLabel(run.coordinatorStatus);
  if (runHasActiveWork(run) && !ACTIVE_OVERRIDE_EXEMPT.has(status)) {
    return statusLabel('running');
  }
  if (
    Number(run.reviewCount ?? 0) > 0 &&
    !TERMINAL_RUN_STATUSES.has(status) &&
    !ACTIVE_OVERRIDE_EXEMPT.has(status)
  ) {
    return '待验收';
  }
  return statusLabel(run.status);
}
