import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceHeader } from '../shell/WorkspaceHeader';

afterEach(cleanup);

function renderHeader(onOpenIssues?: () => void) {
  return render(
    <WorkspaceHeader
      run={null}
      transcript={null}
      loading={false}
      onToggleSidebar={vi.fn()}
      onNewRun={vi.fn()}
      onRefresh={vi.fn()}
      onOpenIssues={onOpenIssues}
    />
  );
}

describe('WorkspaceHeader GitHub Issues entry', () => {
  it('opens the GitHub Issues panel from the more menu', () => {
    const onOpenIssues = vi.fn();
    renderHeader(onOpenIssues);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    const item = screen.getByTestId('open-issues');
    expect(item).toHaveTextContent('GitHub Issues…');
    fireEvent.click(item);
    expect(onOpenIssues).toHaveBeenCalledTimes(1);
  });

  it('omits the entry when no handler is provided', () => {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByTestId('open-issues')).not.toBeInTheDocument();
  });
});
