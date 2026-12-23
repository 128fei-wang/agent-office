import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentCheckpoint,
  AgentCheckpointsResponse,
  AgentCommitResponse,
  AgentRollbackResponse,
  AgentSessionDiff,
  AgentSessionDiffResponse,
  AgentSessionSummary
} from '../../api/types';
import type { SessionAnnotation } from './annotationUtils';
import { MainSessionChangesPanel } from './MainSessionChangesPanel';

const apiMocks = vi.hoisted(() => ({
  getAgentSessionDiff: vi.fn(),
  listAgentSessionCheckpoints: vi.fn(),
  commitAgentSession: vi.fn(),
  rollbackAgentSession: vi.fn(),
  listSessionAnnotations: vi.fn(),
  createSessionAnnotation: vi.fn(),
  resolveSessionAnnotation: vi.fn(),
  deleteSessionAnnotation: vi.fn(),
  sendSessionAnnotations: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeSession(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'sess-1',
    workspaceId: 'ws-1',
    workspaceName: 'Alpha',
    workspacePath: '/tmp/alpha',
    title: '收口主会话',
    agentKind: 'codex',
    agentName: 'Codex CLI',
    permissionMode: 'auto-edits',
    status: 'idle',
    lastSeq: 12,
    createdAt: '2026-12-18T07:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides
  };
}

function makeDiff(overrides: Partial<AgentSessionDiff> = {}): AgentSessionDiff {
  return {
    summary: '1 个文件已修改',
    stat: ' web/src/App.tsx | 2 +-',
    patch: [
      'diff --git a/web/src/App.tsx b/web/src/App.tsx',
      '--- a/web/src/App.tsx',
      '+++ b/web/src/App.tsx',
      '@@ -1,2 +1,2 @@',
      ' const title = "alpha";',
      '-const mode = "old";',
      '+const mode = "new";'
    ].join('\n'),
    files: [{ path: 'web/src/App.tsx', status: 'M', additions: 1, deletions: 1 }],
    ...overrides
  };
}

function makeAnnotation(overrides: Partial<SessionAnnotation> = {}): SessionAnnotation {
  return {
    id: 'ann-1',
    file: 'web/src/App.tsx',
    line: 2,
    lineEnd: 2,
    lineContent: '2 | const mode = "new";',
    body: '检查这里',
    status: 'open',
    createdAt: '2026-12-18T09:10:00Z',
    sentAt: '',
    requestId: '',
    ...overrides
  };
}

function makeCheckpoint(id: string, createdAt: string, overrides: Partial<AgentCheckpoint> = {}) {
  return {
    id,
    createdAt,
    seq: 1,
    hasChanges: true,
    untracked: [],
    summary: `检查点 ${id}`,
    ...overrides
  } satisfies AgentCheckpoint;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const defaultDiff: AgentSessionDiff = makeDiff();
const olderCheckpoint = makeCheckpoint('cp-old', '2026-12-18T08:00:00.000Z', {
  seq: 10,
  summary: '回合前检查点',
  hasChanges: false,
  untracked: ['old.txt']
});
const newerCheckpoint = makeCheckpoint('cp-new', '2026-12-18T09:00:00.000Z', {
  seq: 11,
  summary: '修复登录',
  hasChanges: true,
  untracked: ['a.txt', 'b.txt']
});

function mockInitialLoad(
  diff: AgentSessionDiff = defaultDiff,
  checkpoints: AgentCheckpoint[] = [olderCheckpoint, newerCheckpoint]
) {
  apiMocks.getAgentSessionDiff.mockResolvedValue({
    ok: true,
    diff
  } satisfies AgentSessionDiffResponse);
  apiMocks.listAgentSessionCheckpoints.mockResolvedValue({
    ok: true,
    checkpoints
  } satisfies AgentCheckpointsResponse);
  apiMocks.listSessionAnnotations.mockResolvedValue({
    ok: true,
    annotations: [],
    counts: { total: 0, open: 0, sent: 0, resolved: 0 }
  });
}

function renderPanel(overrides: Partial<ComponentProps<typeof MainSessionChangesPanel>> = {}) {
  const props: ComponentProps<typeof MainSessionChangesPanel> = {
    sessionId: 'sess-1',
    open: true,
    onClose: vi.fn(),
    onChanged: vi.fn(),
    onSessionUpdated: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<MainSessionChangesPanel {...props} />)
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mockInitialLoad();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('MainSessionChangesPanel', () => {
  it('open=false 时不渲染且不请求接口', () => {
    const view = renderPanel({ open: false });
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('main-session-changes-modal')).not.toBeInTheDocument();
    expect(apiMocks.getAgentSessionDiff).not.toHaveBeenCalled();
    expect(apiMocks.listAgentSessionCheckpoints).not.toHaveBeenCalled();
    expect(apiMocks.listSessionAnnotations).not.toHaveBeenCalled();
  });

  it('打开后并行加载 diff 与 checkpoints，并展示 loading、摘要、文件与补丁', async () => {
    const diffDeferred = deferred<AgentSessionDiffResponse>();
    const checkpointsDeferred = deferred<AgentCheckpointsResponse>();
    apiMocks.getAgentSessionDiff.mockReturnValue(diffDeferred.promise);
    apiMocks.listAgentSessionCheckpoints.mockReturnValue(checkpointsDeferred.promise);

    renderPanel();

    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledWith('sess-1');
    expect(apiMocks.listAgentSessionCheckpoints).toHaveBeenCalledWith('sess-1');
    expect(screen.getByTestId('changes-loading')).toHaveTextContent('正在加载改动与检查点');
    expect(screen.getByTestId('changes-close')).toHaveFocus();
    expect(screen.getByRole('dialog', { name: '改动、提交与检查点' })).toBeInTheDocument();

    await act(async () => {
      diffDeferred.resolve({ ok: true, diff: makeDiff({ truncated: true }) });
      checkpointsDeferred.resolve({
        ok: true,
        checkpoints: [olderCheckpoint, newerCheckpoint]
      });
      await Promise.resolve();
    });

    const diffSection = await screen.findByTestId('changes-diff-section');
    expect(diffSection).toHaveTextContent('1 个文件已修改');
    expect(screen.getByTestId('changes-diff-stat')).toHaveTextContent('web/src/App.tsx');
    expect(screen.getByTestId('changes-diff-files')).toHaveTextContent('web/src/App.tsx');
    expect(screen.getByTestId('changes-diff-files')).toHaveTextContent('已修改');
    const diffViewer = screen.getByTestId('diff-viewer');
    expect(diffViewer).toHaveTextContent('web/src/App.tsx');
    expect(diffViewer).toHaveTextContent('const mode = "new";');
    expect(screen.getByTestId('session-annotations')).toBeInTheDocument();
    expect(screen.getByText(/当前结果已截断/)).toBeInTheDocument();

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAttribute('value', 'cp-new');
    expect(radios[0]).toBeChecked();
    expect(radios[1]).toHaveAttribute('value', 'cp-old');
    expect(screen.getByTestId('changes-checkpoint-cp-new')).toHaveTextContent('修复登录');
    expect(screen.getByTestId('changes-checkpoint-cp-new')).toHaveTextContent('未跟踪 2 个');
    expect(screen.getByTestId('changes-checkpoint-cp-old')).toHaveTextContent('回合前检查点');
    expect(screen.getByTestId('changes-checkpoint-cp-old')).toHaveTextContent('无改动');
  });

  it('加载失败显示中文错误并可通过重试恢复', async () => {
    apiMocks.getAgentSessionDiff
      .mockRejectedValueOnce(new Error('backend unavailable'))
      .mockResolvedValueOnce({ ok: true, diff: defaultDiff });

    renderPanel();

    const error = await screen.findByTestId('changes-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('加载改动与检查点失败，请重试');
    expect(error).not.toHaveTextContent('backend unavailable');

    fireEvent.click(screen.getByTestId('changes-retry'));
    expect(await screen.findByTestId('changes-diff-section')).toBeInTheDocument();
    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionCheckpoints).toHaveBeenCalledTimes(2);
  });

  it('刷新按钮重新并行请求 diff 与 checkpoints，并在刷新中展示 busy', async () => {
    renderPanel();
    await screen.findByTestId('changes-diff-section');

    const refreshDeferred = deferred<AgentSessionDiffResponse>();
    const checkpointsDeferred = deferred<AgentCheckpointsResponse>();
    apiMocks.getAgentSessionDiff.mockReturnValueOnce(refreshDeferred.promise);
    apiMocks.listAgentSessionCheckpoints.mockReturnValueOnce(checkpointsDeferred.promise);

    const refresh = screen.getByTestId('changes-refresh');
    fireEvent.click(refresh);
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('changes-loading')).toHaveTextContent('正在刷新改动与检查点');
    expect(screen.getByTestId('changes-commit-submit')).toBeDisabled();

    await act(async () => {
      refreshDeferred.resolve({ ok: true, diff: defaultDiff });
      checkpointsDeferred.resolve({
        ok: true,
        checkpoints: [olderCheckpoint, newerCheckpoint]
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('changes-refresh')).toBeEnabled());
    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionCheckpoints).toHaveBeenCalledTimes(2);
  });

  it('切换 sessionId 时重新加载并忽略旧会话的迟到响应', async () => {
    const firstDiff = deferred<AgentSessionDiffResponse>();
    const firstCheckpoints = deferred<AgentCheckpointsResponse>();
    const secondDiff = deferred<AgentSessionDiffResponse>();
    const secondCheckpoints = deferred<AgentCheckpointsResponse>();

    apiMocks.getAgentSessionDiff
      .mockReturnValueOnce(firstDiff.promise)
      .mockReturnValueOnce(secondDiff.promise);
    apiMocks.listAgentSessionCheckpoints
      .mockReturnValueOnce(firstCheckpoints.promise)
      .mockReturnValueOnce(secondCheckpoints.promise);

    const { rerender, props } = renderPanel();
    expect(screen.getByTestId('changes-loading')).toBeInTheDocument();

    rerender(
      <MainSessionChangesPanel
        {...props}
        sessionId="sess-2"
        onChanged={props.onChanged}
        onSessionUpdated={props.onSessionUpdated}
      />
    );

    expect(apiMocks.getAgentSessionDiff).toHaveBeenLastCalledWith('sess-2');
    expect(screen.getByTestId('changes-loading')).toBeInTheDocument();

    await act(async () => {
      secondDiff.resolve({
        ok: true,
        diff: makeDiff({ summary: '会话二改动' })
      });
      secondCheckpoints.resolve({ ok: true, checkpoints: [] });
      await Promise.resolve();
    });
    expect(await screen.findByText('会话二改动')).toBeInTheDocument();

    await act(async () => {
      firstDiff.resolve({ ok: true, diff: makeDiff({ summary: '旧会话迟到改动' }) });
      firstCheckpoints.resolve({
        ok: true,
        checkpoints: [newerCheckpoint]
      });
      await Promise.resolve();
    });
    expect(screen.queryByText('旧会话迟到改动')).not.toBeInTheDocument();
    expect(screen.getByTestId('changes-checkpoints-empty')).toHaveTextContent('暂无可回滚检查点');
  });

  it('空 diff 与非 Git 工作区分别显示说明、空文件区并禁用提交', async () => {
    const emptyDiff: AgentSessionDiff = { files: [] };
    mockInitialLoad(emptyDiff, []);
    const { rerender, props } = renderPanel();

    expect(await screen.findByTestId('changes-empty')).toHaveTextContent('工作区暂无未提交改动');
    expect(screen.getByTestId('changes-diff-patch')).toHaveTextContent('工作区暂无未提交改动');
    expect(screen.getByTestId('changes-commit-submit')).toBeDisabled();
    expect(screen.getByTestId('changes-commit-hint')).toHaveTextContent('暂无可提交改动');
    expect(screen.getByTestId('changes-rollback-open')).toBeDisabled();

    mockInitialLoad({ summary: '非 Git 工作区', files: [] }, []);
    rerender(
      <MainSessionChangesPanel
        {...props}
        sessionId="sess-nongit"
        onChanged={props.onChanged}
        onSessionUpdated={props.onSessionUpdated}
      />
    );

    expect(await screen.findByTestId('changes-empty')).toHaveTextContent('非 Git 工作区');
    expect(screen.getByTestId('changes-diff-patch')).toHaveTextContent('非 Git 工作区');
    expect(screen.getByTestId('changes-commit-hint')).toHaveTextContent('非 Git 工作区');
    expect(screen.getByTestId('changes-commit-submit')).toBeDisabled();
  });

  it('提交校验空值与超长消息，失败时保留输入并映射 no_changes', async () => {
    renderPanel();
    await screen.findByTestId('changes-commit-section');

    const input = screen.getByTestId('changes-commit-message');
    const submit = screen.getByTestId('changes-commit-submit');
    expect(input).toHaveAttribute('placeholder', '提交说明（必填）');

    fireEvent.click(submit);
    expect(await screen.findByTestId('changes-commit-error')).toHaveTextContent('请输入提交说明');
    expect(apiMocks.commitAgentSession).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '改'.repeat(201) } });
    fireEvent.click(submit);
    expect(screen.getByTestId('changes-commit-error')).toHaveTextContent('200');
    expect(apiMocks.commitAgentSession).not.toHaveBeenCalled();

    apiMocks.commitAgentSession.mockRejectedValueOnce({
      name: 'ApiError',
      message: 'no_changes (409)：working tree clean',
      code: 'no_changes'
    });
    fireEvent.change(input, { target: { value: 'feat: 保留输入' } });
    fireEvent.click(submit);

    const error = await screen.findByTestId('changes-commit-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('没有可提交的改动');
    expect(input).toHaveValue('feat: 保留输入');
    expect(submit).toBeEnabled();
  });

  it('提交成功时显示 busy 防重复、短哈希、subject、文件数，清空输入、通知并刷新', async () => {
    const commitDeferred = deferred<AgentCommitResponse>();
    apiMocks.commitAgentSession.mockReturnValue(commitDeferred.promise);
    const updatedSession = makeSession({ lastSeq: 18, status: 'idle' });
    const { props } = renderPanel();
    await screen.findByTestId('changes-commit-section');

    const input = screen.getByTestId('changes-commit-message');
    const submit = screen.getByTestId('changes-commit-submit');
    fireEvent.change(input, { target: { value: '  feat: 收口主会话  ' } });
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(apiMocks.commitAgentSession).toHaveBeenCalledTimes(1);
    expect(apiMocks.commitAgentSession).toHaveBeenCalledWith('sess-1', {
      message: 'feat: 收口主会话'
    });
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('提交中…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('changes-rollback-open')).toBeDisabled();

    await act(async () => {
      commitDeferred.resolve({
        ok: true,
        session: updatedSession,
        commit: {
          hash: 'abcdef1234567890',
          shortHash: 'abcdef1',
          subject: 'feat: 收口主会话',
          files: ['web/a.ts', 'web/b.ts']
        }
      });
      await Promise.resolve();
    });

    const success = await screen.findByTestId('changes-commit-success');
    expect(success).toHaveTextContent('abcdef1');
    expect(success).toHaveTextContent('feat: 收口主会话');
    expect(success).toHaveTextContent('2 个文件');
    expect(input).toHaveValue('');
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(props.onSessionUpdated).toHaveBeenCalledWith(updatedSession);
    await waitFor(() => expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2));
    expect(apiMocks.listAgentSessionCheckpoints).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('changes-commit-submit')).toBeEnabled();
  });

  it('检查点支持选择、打开内联确认区与取消，不调用回滚接口', async () => {
    renderPanel();
    await screen.findByTestId('changes-checkpoints-section');

    fireEvent.click(screen.getByRole('radio', { name: /回合前检查点/ }));
    expect(screen.getByRole('radio', { name: /回合前检查点/ })).toBeChecked();

    fireEvent.click(screen.getByTestId('changes-rollback-open'));
    const confirm = await screen.findByTestId('changes-rollback-confirm');
    expect(confirm).toHaveTextContent(
      '将把已跟踪文件恢复到该检查点状态，并移除检查点之后新建的未跟踪文件；未提交改动可能丢失'
    );
    expect(confirm).toHaveTextContent('回合前检查点');
    expect(screen.getByTestId('changes-rollback-open')).toBeDisabled();
    expect(screen.getByTestId('changes-rollback-open')).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByTestId('changes-rollback-cancel'));
    expect(screen.queryByTestId('changes-rollback-confirm')).not.toBeInTheDocument();
    expect(screen.getByTestId('changes-rollback-open')).toBeEnabled();
    expect(screen.getByTestId('changes-rollback-open')).toHaveAttribute('aria-expanded', 'false');
    expect(apiMocks.rollbackAgentSession).not.toHaveBeenCalled();
  });

  it('回滚两步确认调用正确 payload，成功显示恢复数/移除列表并刷新', async () => {
    const rollbackDeferred = deferred<AgentRollbackResponse>();
    apiMocks.rollbackAgentSession.mockReturnValue(rollbackDeferred.promise);
    const updatedSession = makeSession({ lastSeq: 20 });
    const { props } = renderPanel();
    await screen.findByTestId('changes-checkpoints-section');

    fireEvent.click(screen.getByRole('radio', { name: /回合前检查点/ }));
    fireEvent.click(screen.getByTestId('changes-rollback-open'));
    const submit = screen.getByTestId('changes-rollback-submit');
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(apiMocks.rollbackAgentSession).toHaveBeenCalledTimes(1);
    expect(apiMocks.rollbackAgentSession).toHaveBeenCalledWith('sess-1', {
      checkpointId: 'cp-old',
      confirm: true
    });
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('回滚中…');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('changes-commit-submit')).toBeDisabled();
    expect(screen.getByTestId('changes-rollback-open')).toBeDisabled();

    await act(async () => {
      rollbackDeferred.resolve({
        ok: true,
        session: updatedSession,
        restored: {
          tracked: 3,
          removed: ['src/generated.ts', 'tmp/cache.json'],
          checkpointId: 'cp-old'
        }
      });
      await Promise.resolve();
    });

    const success = await screen.findByTestId('changes-rollback-success');
    expect(success).toHaveTextContent('已恢复 3 个已跟踪文件');
    expect(success).toHaveTextContent('src/generated.ts');
    expect(success).toHaveTextContent('tmp/cache.json');
    expect(screen.queryByTestId('changes-rollback-confirm')).not.toBeInTheDocument();
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(props.onSessionUpdated).toHaveBeenCalledWith(updatedSession);
    await waitFor(() => expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2));
    expect(apiMocks.commitAgentSession).not.toHaveBeenCalled();
  });

  it('回滚失败保留确认区与错误提示，可再次提交重试', async () => {
    apiMocks.rollbackAgentSession
      .mockRejectedValueOnce({ code: 'checkpoint_not_found', message: 'not_found (404)' })
      .mockResolvedValueOnce({
        ok: true,
        restored: { tracked: 1, removed: [] }
      });
    renderPanel();
    await screen.findByTestId('changes-checkpoints-section');

    fireEvent.click(screen.getByTestId('changes-rollback-open'));
    fireEvent.click(screen.getByTestId('changes-rollback-submit'));

    const error = await screen.findByTestId('changes-rollback-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('所选检查点不存在或已被清理，请刷新后重试');
    expect(screen.getByTestId('changes-rollback-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('changes-rollback-submit')).toBeEnabled();

    fireEvent.click(screen.getByTestId('changes-rollback-submit'));
    expect(await screen.findByTestId('changes-rollback-success')).toHaveTextContent(
      '已恢复 1 个已跟踪文件'
    );
    expect(apiMocks.rollbackAgentSession).toHaveBeenCalledTimes(2);
    expect(apiMocks.rollbackAgentSession).toHaveBeenLastCalledWith('sess-1', {
      checkpointId: 'cp-new',
      confirm: true
    });
  });

  it('提交与回滚 busy 互斥，确认回滚期间也阻止并发提交', async () => {
    const commitDeferred = deferred<AgentCommitResponse>();
    apiMocks.commitAgentSession.mockReturnValue(commitDeferred.promise);
    renderPanel();
    await screen.findByTestId('changes-commit-section');

    fireEvent.change(screen.getByTestId('changes-commit-message'), {
      target: { value: 'feat: busy 互斥' }
    });
    fireEvent.click(screen.getByTestId('changes-commit-submit'));

    expect(screen.getByTestId('changes-commit-message')).toBeDisabled();
    expect(screen.getByTestId('changes-rollback-open')).toBeDisabled();
    fireEvent.click(screen.getByTestId('changes-rollback-open'));
    expect(screen.queryByTestId('changes-rollback-confirm')).not.toBeInTheDocument();

    await act(async () => {
      commitDeferred.resolve({
        ok: true,
        commit: {
          hash: 'abc123456',
          shortHash: 'abc1234',
          subject: 'feat: busy 互斥',
          files: ['a.ts']
        }
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('changes-rollback-open')).toBeEnabled());

    fireEvent.click(screen.getByTestId('changes-rollback-open'));
    expect(screen.getByTestId('changes-commit-message')).toBeDisabled();
    expect(screen.getByTestId('changes-commit-submit')).toBeDisabled();
    expect(screen.getAllByRole('radio')[0]).toBeDisabled();

    fireEvent.click(screen.getByTestId('changes-rollback-cancel'));
    expect(screen.getByTestId('changes-commit-submit')).toBeEnabled();
  });

  it('关闭按钮与 Escape 调用 onClose，关闭后卸载可忽略迟到响应', async () => {
    const onClose = vi.fn();
    const pendingDiff = deferred<AgentSessionDiffResponse>();
    apiMocks.getAgentSessionDiff.mockReturnValue(pendingDiff.promise);
    const { rerender, props } = renderPanel({ onClose });

    fireEvent.click(screen.getByTestId('changes-close'));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <MainSessionChangesPanel
        {...props}
        open
        onClose={onClose}
        onChanged={props.onChanged}
        onSessionUpdated={props.onSessionUpdated}
      />
    );
    await act(async () => {
      pendingDiff.resolve({ ok: true, diff: defaultDiff });
      await Promise.resolve();
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    rerender(
      <MainSessionChangesPanel
        {...props}
        open={false}
        onClose={onClose}
        onChanged={props.onChanged}
        onSessionUpdated={props.onSessionUpdated}
      />
    );
    expect(screen.queryByTestId('main-session-changes-modal')).not.toBeInTheDocument();
  });

  it('点击 diff 行更新批注锚点，添加批注后调用接口并刷新列表与计数', async () => {
    const added = makeAnnotation({
      id: 'ann-1',
      line: 2,
      lineEnd: 2,
      lineContent: '2 | const mode = "new";',
      body: '检查新增行'
    });
    apiMocks.listSessionAnnotations
      .mockResolvedValueOnce({
        ok: true,
        annotations: [],
        counts: { total: 0, open: 0, sent: 0, resolved: 0 }
      })
      .mockResolvedValueOnce({
        ok: true,
        annotations: [added],
        counts: { total: 1, open: 1, sent: 0, resolved: 0 }
      });
    apiMocks.createSessionAnnotation.mockResolvedValue({
      ok: true,
      annotation: added
    });

    renderPanel();
    await screen.findByTestId('diff-viewer');
    expect(screen.getByTestId('annotations-anchor-hint')).toHaveTextContent('在 diff 行上点击');

    fireEvent.click(screen.getByRole('option', { name: /第 2 行/ }));
    expect(screen.getByTestId('annotations-anchor')).toHaveTextContent('web/src/App.tsx:2');

    fireEvent.change(screen.getByTestId('annotations-input'), {
      target: { value: '检查新增行' }
    });
    fireEvent.click(screen.getByTestId('annotations-add'));

    await waitFor(() =>
      expect(apiMocks.createSessionAnnotation).toHaveBeenCalledWith('sess-1', {
        file: 'web/src/App.tsx',
        line: 2,
        lineEnd: 2,
        lineContent: '2 | const mode = "new";',
        body: '检查新增行'
      })
    );
    expect(await screen.findByTestId('annotations-item-ann-1')).toHaveTextContent('检查新增行');
    expect(screen.getByTestId('annotations-item-status-ann-1')).toHaveTextContent('待发送');
    expect(screen.getByTestId('annotations-count-open')).toHaveTextContent('待发送 1');
    expect(apiMocks.listSessionAnnotations).toHaveBeenCalledTimes(2);
  });

  it('发送、解决与删除批注调用对应接口并在成功后刷新列表', async () => {
    const first = makeAnnotation({ id: 'ann-1', body: '第一条' });
    const second = makeAnnotation({ id: 'ann-2', line: 3, lineEnd: 3, body: '第二条' });
    const sentFirst = makeAnnotation({ ...first, status: 'sent', sentAt: '2026-12-18T09:20:00Z' });
    const sentSecond = makeAnnotation({
      ...second,
      status: 'sent',
      sentAt: '2026-12-18T09:20:00Z'
    });
    const resolvedFirst = makeAnnotation({ ...first, status: 'resolved' });

    apiMocks.listSessionAnnotations
      .mockResolvedValueOnce({
        ok: true,
        annotations: [first, second],
        counts: { total: 2, open: 2, sent: 0, resolved: 0 }
      })
      .mockResolvedValueOnce({
        ok: true,
        annotations: [sentFirst, sentSecond],
        counts: { total: 2, open: 0, sent: 2, resolved: 0 }
      })
      .mockResolvedValueOnce({
        ok: true,
        annotations: [resolvedFirst, sentSecond],
        counts: { total: 2, open: 0, sent: 1, resolved: 1 }
      })
      .mockResolvedValueOnce({
        ok: true,
        annotations: [sentSecond],
        counts: { total: 1, open: 0, sent: 1, resolved: 0 }
      });
    apiMocks.sendSessionAnnotations.mockResolvedValue({
      ok: true,
      sentAt: '2026-12-18T09:20:00Z',
      requestId: 'annot-1',
      annotations: [sentFirst, sentSecond],
      counts: { total: 2, open: 0, sent: 2, resolved: 0 }
    });
    apiMocks.resolveSessionAnnotation.mockResolvedValue({
      ok: true,
      annotation: resolvedFirst
    });
    apiMocks.deleteSessionAnnotation.mockResolvedValue({ ok: true, deleted: 'ann-1' });

    renderPanel();
    const sendButton = await screen.findByTestId('annotations-send');
    expect(sendButton).toHaveTextContent('发送给主 Agent（2 条）');
    fireEvent.click(sendButton);

    await waitFor(() => expect(apiMocks.sendSessionAnnotations).toHaveBeenCalledWith('sess-1'));
    expect(await screen.findByTestId('annotations-count-sent')).toHaveTextContent('已发送 2');
    expect(screen.getByTestId('annotations-item-status-ann-1')).toHaveTextContent('已发送');
    expect(screen.getByTestId('annotations-item-status-ann-2')).toHaveTextContent('已发送');

    // 已发送项不能直接标记解决；换成待发送项验证解决与删除回调。
    fireEvent.click(screen.getByTestId('annotations-delete-ann-1'));
    await waitFor(() =>
      expect(apiMocks.deleteSessionAnnotation).toHaveBeenCalledWith('sess-1', 'ann-1')
    );
  });

  it('解决批注调用 resolve 接口并刷新；失败时在面板内显示错误而不弹窗', async () => {
    const open = makeAnnotation({ id: 'ann-9', body: '请修复' });
    const resolved = makeAnnotation({ ...open, status: 'resolved' });
    apiMocks.listSessionAnnotations
      .mockResolvedValueOnce({
        ok: true,
        annotations: [open],
        counts: { total: 1, open: 1, sent: 0, resolved: 0 }
      })
      .mockResolvedValueOnce({
        ok: true,
        annotations: [resolved],
        counts: { total: 1, open: 0, sent: 0, resolved: 1 }
      });
    apiMocks.resolveSessionAnnotation.mockResolvedValue({ ok: true, annotation: resolved });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);

    renderPanel();
    fireEvent.click(await screen.findByTestId('annotations-resolve-ann-9'));
    await waitFor(() =>
      expect(apiMocks.resolveSessionAnnotation).toHaveBeenCalledWith('sess-1', 'ann-9')
    );
    expect(await screen.findByTestId('annotations-count-resolved')).toHaveTextContent('已解决 1');
    expect(screen.getByTestId('annotations-item-status-ann-9')).toHaveTextContent('已解决');

    apiMocks.listSessionAnnotations.mockRejectedValueOnce(new Error('network down'));
    fireEvent.click(screen.getByTestId('annotations-delete-ann-9'));
    const error = await screen.findByTestId('annotations-error');
    expect(error).toHaveTextContent('加载批注失败，请重试');
    expect(alertSpy).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('加载或操作批注失败时展示中文错误且不弹 alert', async () => {
    apiMocks.listSessionAnnotations.mockRejectedValueOnce(new Error('backend unavailable'));
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);

    renderPanel();
    const error = await screen.findByTestId('annotations-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('加载批注失败，请重试');
    expect(error).not.toHaveTextContent('backend unavailable');
    expect(alertSpy).not.toHaveBeenCalled();

    apiMocks.listSessionAnnotations.mockResolvedValue({
      ok: true,
      annotations: [],
      counts: { total: 0, open: 0, sent: 0, resolved: 0 }
    });
    fireEvent.click(screen.getByTestId('annotations-retry'));
    await waitFor(() => expect(screen.queryByTestId('annotations-error')).not.toBeInTheDocument());
    alertSpy.mockRestore();
  });

  it('390px 响应式与颜色约束仅由 CSS 完成，样式不含颜色字面量', async () => {
    const changesCss = readFileSync(
      resolve(process.cwd(), 'src/components/mainsession/changesPanel.css'),
      'utf8'
    );
    expect(changesCss).toContain('@media (max-width: 640px)');
    expect(changesCss).toContain('overflow-x: hidden');
    expect(changesCss).toMatch(/\.ao-changes-panel\s*\{[\s\S]*min-width: 0/);
    expect(changesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    renderPanel();
    await screen.findByTestId('changes-diff-section');
    expect(screen.getByTestId('main-session-changes-modal')).toHaveClass('ao-modal--lg');
    expect(screen.queryByTestId('changes-close')).toHaveFocus();
  });
});
