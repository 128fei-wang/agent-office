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

export function isRunSchedulingPaused(run: RunSummary | null | undefined): boolean {
  if (!run) return false;
  return run.status === 'paused' || run.auto === false;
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
  if (status === 'running') return coordinator === 'idle' ? 'idle' : 'running';
  if (status === 'starting' || status === 'dispatched' || status === 'queued') return 'running';
  if (status === 'paused' || status === 'review' || status === 'blocked' || status === 'racing') {
    return 'warning';
  }
  return 'idle';
}

export function runStatusText(run: RunSummary | null): string {
  if (!run) return statusLabel();
  if (run.status) return statusLabel(run.status);
  return coordinatorStatusLabel(run.coordinatorStatus);
}
