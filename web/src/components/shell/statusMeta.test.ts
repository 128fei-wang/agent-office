import { describe, expect, it } from 'vitest';
import { runHasActiveWork, runStatusText, runStatusTone } from './statusMeta';

describe('run status with active workers', () => {
  it('shows 运行中 for a board run that has manually dispatched workers', () => {
    const run = { id: 'run-1', status: 'ready', mode: 'board', activeCount: 4 };
    expect(runHasActiveWork(run)).toBe(true);
    expect(runStatusText(run)).toBe('运行中');
    expect(runStatusTone(run)).toBe('running');
  });

  it('keeps terminal run statuses even when activeCount is stale', () => {
    const run = { id: 'run-1', status: 'done', activeCount: 2 };
    expect(runHasActiveWork(run)).toBe(false);
    expect(runStatusText(run)).toBe('已完成');
    expect(runStatusTone(run)).toBe('success');
  });

  it('keeps paused/review labels while work is still active', () => {
    expect(runStatusTone({ id: 'run-1', status: 'paused', activeCount: 1 })).toBe('warning');
    expect(runStatusText({ id: 'run-1', status: 'paused', activeCount: 1 })).toBe('已暂停');
    expect(runStatusText({ id: 'run-1', status: 'review', activeCount: 1 })).toBe('待验收');
  });

  it('shows running for a coordinator run with active workers while coordinator is idle', () => {
    const run = { id: 'run-1', status: 'running', coordinatorStatus: 'idle', activeCount: 2 };
    expect(runStatusText(run)).toBe('运行中');
    expect(runStatusTone(run)).toBe('running');
  });

  it('shows 待验收 when idle board runs have completed work waiting for review', () => {
    const run = {
      id: 'run-review',
      status: 'ready',
      mode: 'board',
      activeCount: 0,
      reviewCount: 4
    };
    expect(runStatusText(run)).toBe('待验收');
    expect(runStatusTone(run)).toBe('warning');
  });

  it('keeps the standby label when a board run has no active workers', () => {
    const run = { id: 'run-1', status: 'ready', mode: 'board', activeCount: 0 };
    expect(runHasActiveWork(run)).toBe(false);
    expect(runStatusText(run)).toBe('待命');
    expect(runStatusTone(run)).toBe('idle');
  });
});
