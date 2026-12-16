import { describe, expect, it } from 'vitest';
import type { Gate, Transcript, Worker } from '../../api/types';
import {
  collectAttention,
  countAttention,
  findLinkedOpenGate,
  isStoppableWaitingWorker
} from './attention';

function makeGate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: 'gate-1',
    kind: 'question',
    status: 'open',
    question: '请选择方案',
    createdAt: '2026-12-16T10:00:00.000Z',
    ...overrides
  };
}

function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'worker-1',
    agentName: 'Worker One',
    status: 'running',
    ...overrides
  };
}

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-1', status: 'running' },
    ...overrides
  };
}

describe('collectAttention', () => {
  it('returns empty groups for null and malformed transcript fields', () => {
    expect(collectAttention(null)).toEqual({
      openGates: [],
      waitingWorkers: [],
      failedDispatches: []
    });

    const malformed = {
      gates: 'not-an-array',
      workers: { id: 'not-an-array' },
      dispatches: null
    } as unknown as Transcript;
    expect(collectAttention(malformed)).toEqual({
      openGates: [],
      waitingWorkers: [],
      failedDispatches: []
    });

    const invalidRows = {
      run: { id: 'run-malformed' },
      gates: [null, 'bad', { question: 'missing id' }, { id: '   ', status: 'open' }],
      workers: [null, 42, { observation: { waitingOnHuman: true } }],
      dispatches: ['bad', { status: 'failed' }]
    } as unknown as Transcript;
    expect(collectAttention(invalidRows)).toEqual({
      openGates: [],
      waitingWorkers: [],
      failedDispatches: []
    });
  });

  it('keeps only open gates, excludes terminal or resolved gates, dedupes and sorts by createdAt', () => {
    const transcript = makeTranscript({
      gates: [
        makeGate({ id: 'resolved', status: 'resolved', createdAt: '2026-12-16T08:00:00.000Z' }),
        makeGate({
          id: 'resolved-empty',
          status: 'resolved',
          resolution: '',
          createdAt: '2026-12-16T08:01:00.000Z'
        }),
        makeGate({ id: 'rejected', status: 'rejected' }),
        makeGate({ id: 'cancelled', status: 'cancelled' }),
        makeGate({ id: 'closed', status: 'closed' }),
        makeGate({ id: 'expired', status: 'expired' }),
        makeGate({ id: 'stale-resolution', status: 'open', resolution: '已处理' }),
        makeGate({ id: 'open-late', status: 'open', createdAt: '2026-12-16T11:00:00.000Z' }),
        makeGate({ id: 'open-late', status: 'open', createdAt: '2026-12-16T12:00:00.000Z' }),
        makeGate({ id: 'pending', status: 'pending', createdAt: '2026-12-16T10:00:00.000Z' }),
        makeGate({ id: 'implicit-open', status: '', createdAt: 'not-a-date' }),
        makeGate({ id: 'implicit-open-later', status: '', createdAt: '' })
      ]
    });

    const attention = collectAttention(transcript);
    expect(attention.openGates.map((gate) => gate.id)).toEqual([
      'pending',
      'open-late',
      'implicit-open',
      'implicit-open-later'
    ]);
    expect(attention.openGates[1].createdAt).toBe('2026-12-16T11:00:00.000Z');
  });

  it('merges dispatches and workers, includes only non-terminal human waits, and keeps failed/error workers', () => {
    const transcript = makeTranscript({
      workers: [
        makeWorker({
          id: 'waiting-worker',
          taskId: 'task-1',
          observation: {
            waitingOnHuman: true,
            source: 'gate',
            gateId: 'gate-wait',
            reason: '等待回答'
          }
        }),
        makeWorker({
          id: 'stopped-waiting',
          status: 'stopped',
          observation: { waitingOnHuman: true }
        }),
        makeWorker({
          id: 'failed-waiting',
          status: 'failed',
          error: 'start failed',
          observation: { waitingOnHuman: true }
        }),
        makeWorker({
          id: 'merged-worker',
          agentName: 'Worker Overlay',
          status: 'running',
          observation: { waitingOnHuman: true, reason: '等待确认' }
        }),
        makeWorker({
          id: 'not-waiting',
          observation: { waitingOnHuman: false }
        })
      ],
      dispatches: [
        makeWorker({
          id: 'merged-worker',
          agentName: 'Stale Dispatch Name',
          taskId: 'task-merged',
          status: 'failed',
          error: 'stale failure'
        }),
        makeWorker({
          id: 'dispatch-waiting',
          status: 'waiting_approval',
          observation: { waitingOnHuman: true, reason: '等待审批' }
        }),
        makeWorker({
          id: 'dispatch-waiting',
          status: 'waiting_approval',
          observation: { waitingOnHuman: true, reason: '等待审批' }
        }),
        makeWorker({
          id: 'dispatch-error',
          status: 'error',
          error: 'connection failed',
          workerSummary: '启动失败'
        }),
        makeWorker({
          id: 'completed-worker',
          status: 'completed'
        })
      ]
    });

    const attention = collectAttention(transcript);
    expect(attention.waitingWorkers.map((worker) => worker.id)).toEqual([
      'waiting-worker',
      'merged-worker',
      'dispatch-waiting'
    ]);
    expect(attention.waitingWorkers[1]).toMatchObject({
      agentName: 'Worker Overlay',
      taskId: 'task-merged',
      status: 'running',
      observation: { waitingOnHuman: true, reason: '等待确认' }
    });

    expect(attention.failedDispatches.map((worker) => worker.id)).toEqual([
      'failed-waiting',
      'dispatch-error'
    ]);
    expect(attention.failedDispatches[1]).toMatchObject({
      error: 'connection failed',
      workerSummary: '启动失败'
    });
  });
});

describe('findLinkedOpenGate and countAttention', () => {
  it('links by observation gateId or dispatchId and dedupes linked waits in the total count', () => {
    const gates = [
      makeGate({ id: 'gate-by-id', dispatchId: 'other-dispatch' }),
      makeGate({ id: 'gate-by-dispatch', dispatchId: 'worker-dispatch' }),
      makeGate({ id: 'gate-unrelated' })
    ];
    const waitingWorkers = [
      makeWorker({
        id: 'worker-by-id',
        observation: { waitingOnHuman: true, gateId: 'gate-by-id' }
      }),
      makeWorker({
        id: 'worker-dispatch',
        observation: { waitingOnHuman: true }
      }),
      makeWorker({
        id: 'worker-unlinked',
        observation: { waitingOnHuman: true }
      })
    ];
    const failedDispatches = [
      makeWorker({ id: 'failed-1', status: 'failed', error: 'boom' }),
      makeWorker({ id: 'failed-1', status: 'failed', error: 'duplicate' })
    ];
    const items = { openGates: gates, waitingWorkers, failedDispatches };

    expect(findLinkedOpenGate(waitingWorkers[0], gates)?.id).toBe('gate-by-id');
    expect(findLinkedOpenGate(waitingWorkers[1], gates)?.id).toBe('gate-by-dispatch');
    expect(findLinkedOpenGate(waitingWorkers[2], gates)).toBeUndefined();

    expect(countAttention(items)).toBe(5);
    expect(
      countAttention({
        openGates: [...gates, gates[0]],
        waitingWorkers: [...waitingWorkers, waitingWorkers[0]],
        failedDispatches: [...failedDispatches, failedDispatches[0]]
      })
    ).toBe(5);
  });

  it('counts a worker linked only to a closed gate separately from open gates', () => {
    const items = {
      openGates: [makeGate({ id: 'open-gate', status: 'open' })],
      waitingWorkers: [
        makeWorker({
          id: 'worker-closed-gate',
          observation: { waitingOnHuman: true, gateId: 'closed-gate' }
        })
      ],
      failedDispatches: []
    };

    expect(countAttention(items)).toBe(2);
  });
});

describe('isStoppableWaitingWorker', () => {
  it('allows only active local top-level waiting workers', () => {
    for (const status of [
      'starting',
      'running',
      'waiting',
      'waiting_human',
      'waiting_input',
      'waiting_approval'
    ]) {
      expect(
        isStoppableWaitingWorker(
          makeWorker({
            status,
            observation: { waitingOnHuman: true },
            environment: 'local',
            hostId: 'local',
            transport: 'local'
          })
        )
      ).toBe(true);
    }

    expect(
      isStoppableWaitingWorker(
        makeWorker({
          status: 'running',
          observation: { waitingOnHuman: true },
          codeRunStatus: 'running'
        })
      )
    ).toBe(true);
  });

  it('rejects terminal, non-waiting, non-active, remote, child and released workers', () => {
    const base = makeWorker({
      status: 'running',
      observation: { waitingOnHuman: true }
    });
    const rejected: Worker[] = [
      { ...base, id: '' },
      { ...base, observation: { waitingOnHuman: false } },
      { ...base, status: 'completed' },
      { ...base, status: 'failed' },
      { ...base, status: 'stopped' },
      { ...base, status: 'queued' },
      { ...base, status: 'unknown' },
      { ...base, environment: 'remote' },
      { ...base, hostId: 'worker-host-2' },
      { ...base, transport: 'relay' },
      { ...base, remoteHostId: 'host-1' },
      { ...base, remoteJobId: 'job-1' },
      { ...base, parentDispatchId: 'parent-1' },
      { ...base, depth: 1 },
      { ...base, lineage: { isChild: true } },
      { ...base, codeRunStatus: 'waiting_approval' },
      { ...base, codeRunStatus: 'failed' },
      { ...base, released: true },
      { ...base, releasedAt: '2026-12-16T10:00:00.000Z' },
      { ...base, removed: true },
      { ...base, abandoned: true },
      { ...base, fenced: true }
    ];

    for (const worker of rejected) {
      expect(isStoppableWaitingWorker(worker), JSON.stringify(worker)).toBe(false);
    }
  });
});
