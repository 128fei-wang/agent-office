import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Transcript } from '../../api/types';
import { AcceptanceReviewModal } from './AcceptanceReviewModal';

afterEach(() => {
  cleanup();
});

const transcript: Transcript = {
  run: { id: 'run-1', workspaceName: 'Agent Office' },
  tasks: [{ id: 'task-1', title: '完成验收面板', status: 'review' }],
  dispatches: [
    {
      id: 'disp-1',
      taskId: 'task-1',
      status: 'completed',
      agentName: 'Codex B',
      branch: 'ao/cr-1',
      diffStat: '2 files changed, 10 insertions(+)',
      startedAt: '2026-12-18T09:00:00Z',
      endedAt: '2026-12-18T09:01:00Z'
    }
  ],
  messages: []
};

describe('AcceptanceReviewModal', () => {
  it('renders the pending acceptance list in a dialog and accepts a task', async () => {
    const onAccept = vi.fn();
    const onClose = vi.fn();
    render(
      <AcceptanceReviewModal open onClose={onClose} transcript={transcript} onAccept={onAccept} />
    );

    expect(screen.getByTestId('acceptance-modal')).toBeTruthy();
    expect(screen.getByTestId('acceptance-item-task-1')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId('acceptance-accept-task-1'));
    });
    expect(onAccept).toHaveBeenCalledWith('task-1', 'disp-1');

    fireEvent.click(screen.getByTestId('acceptance-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays closed when open is false', () => {
    render(
      <AcceptanceReviewModal
        open={false}
        onClose={() => undefined}
        transcript={transcript}
        onAccept={() => undefined}
      />
    );
    expect(screen.queryByTestId('acceptance-modal')).toBeNull();
  });
});
