import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { CreatePrResult } from '../../api/types';
import { CreatePrDialog } from './CreatePrDialog';

vi.mock('../../api/client', () => ({
  api: {
    createPr: vi.fn()
  }
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('CreatePrDialog', () => {
  it('默认生成正文，空标题、超长字段和非法 base 在客户端校验且不发请求', () => {
    const onClose = vi.fn();
    render(<CreatePrDialog open codeRunId="cr-1" branch="feature/pr-ui" onClose={onClose} />);

    expect(screen.getByRole('dialog', { name: '创建 Pull Request' })).toBeInTheDocument();
    expect(screen.getByTestId('pr-title-input')).toHaveValue('');
    expect(screen.getByTestId('pr-body-input')).toHaveValue(
      'Created from Agent Office Code Workspace.\n\nRun: `cr-1`\nBranch: `feature/pr-ui`'
    );
    expect(screen.getByTestId('pr-base-input')).toHaveValue('');
    expect(screen.getByTestId('pr-draft-checkbox')).not.toBeChecked();

    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(screen.getByTestId('pr-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('pr-error')).toHaveTextContent('PR 标题不能为空');
    expect(api.createPr).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('pr-title-input'), { target: { value: 'x'.repeat(161) } });
    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(screen.getByTestId('pr-error')).toHaveTextContent('PR 标题不能超过 160 个字符');
    expect(api.createPr).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('pr-title-input'), { target: { value: '有效标题' } });
    fireEvent.change(screen.getByTestId('pr-body-input'), { target: { value: 'b'.repeat(8001) } });
    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(screen.getByTestId('pr-error')).toHaveTextContent('PR 正文不能超过 8000 个字符');
    expect(api.createPr).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('pr-body-input'), { target: { value: '有效正文' } });
    fireEvent.change(screen.getByTestId('pr-base-input'), { target: { value: '--help' } });
    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(screen.getByTestId('pr-error')).toHaveTextContent('base 分支名不合法');
    expect(api.createPr).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('pr-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('透传已填写字段、处理中防重复并在成功后展示安全 URL', async () => {
    const pending = deferred<CreatePrResult>();
    vi.mocked(api.createPr).mockReturnValueOnce(pending.promise);
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const result: CreatePrResult = {
      ok: true,
      url: 'https://github.com/acme/office/pull/42',
      run: {
        id: 'cr-1',
        prUrl: 'https://github.com/acme/office/pull/42'
      }
    };

    render(
      <CreatePrDialog
        open
        codeRunId="cr-1"
        branch="feature/pr-ui"
        defaultTitle="默认标题"
        defaultBody="默认正文"
        onClose={onClose}
        onCreated={onCreated}
      />
    );

    expect(screen.getByTestId('pr-title-input')).toHaveValue('默认标题');
    expect(screen.getByTestId('pr-body-input')).toHaveValue('默认正文');
    fireEvent.change(screen.getByTestId('pr-title-input'), { target: { value: '  新标题  ' } });
    fireEvent.change(screen.getByTestId('pr-body-input'), { target: { value: '  新正文  ' } });
    fireEvent.change(screen.getByTestId('pr-base-input'), { target: { value: '  main  ' } });
    fireEvent.click(screen.getByTestId('pr-draft-checkbox'));
    fireEvent.click(screen.getByTestId('pr-submit'));

    expect(api.createPr).toHaveBeenCalledTimes(1);
    expect(api.createPr).toHaveBeenCalledWith('cr-1', {
      title: '新标题',
      body: '新正文',
      base: 'main',
      draft: true
    });
    const busyButton = screen.getByRole('button', { name: '创建中…' });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busyButton);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(api.createPr).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve(result);
    });

    const success = await screen.findByTestId('pr-success');
    expect(success).toHaveAttribute('role', 'status');
    expect(success).toHaveTextContent('PR 已创建');
    const link = screen.getByTestId('pr-result-link');
    expect(link).toHaveAttribute('href', 'https://github.com/acme/office/pull/42');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('https://github.com/acme/office/pull/42');
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: true,
        url: 'https://github.com/acme/office/pull/42'
      })
    );

    const doneButton = screen.getByRole('button', { name: '已创建' });
    expect(doneButton).toBeDisabled();
    fireEvent.click(doneButton);
    expect(api.createPr).toHaveBeenCalledTimes(1);
  });

  it('仅标题时省略空字段，成功无 URL 时如实提示且不生成链接', async () => {
    vi.mocked(api.createPr).mockResolvedValueOnce({ ok: true, url: '' });
    render(
      <CreatePrDialog open codeRunId="cr-1" defaultTitle="" defaultBody="" onClose={vi.fn()} />
    );

    fireEvent.change(screen.getByTestId('pr-title-input'), { target: { value: '仅标题' } });
    fireEvent.click(screen.getByTestId('pr-submit'));

    await waitFor(() => {
      expect(api.createPr).toHaveBeenCalledWith('cr-1', { title: '仅标题' });
    });
    const success = await screen.findByTestId('pr-success');
    expect(success).toHaveTextContent('PR 已创建，请在 GitHub 查看');
    expect(screen.queryByTestId('pr-result-link')).not.toBeInTheDocument();
  });

  it('服务端错误显示中文映射并保留输入，可重试成功', async () => {
    vi.mocked(api.createPr)
      .mockRejectedValueOnce(
        Object.assign(new Error('gh_missing (409)：GitHub CLI (gh) is not installed'), {
          code: 'gh_missing',
          status: 409
        })
      )
      .mockResolvedValueOnce({ ok: true, url: 'https://github.com/acme/office/pull/9' });
    const onCreated = vi.fn();
    render(
      <CreatePrDialog
        open
        codeRunId="cr-1"
        defaultTitle="标题"
        defaultBody="正文"
        onClose={vi.fn()}
        onCreated={onCreated}
      />
    );

    fireEvent.change(screen.getByTestId('pr-base-input'), { target: { value: 'main' } });
    fireEvent.click(screen.getByTestId('pr-submit'));

    const alert = await screen.findByTestId('pr-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('未检测到 GitHub CLI (gh)');
    expect(alert).toHaveTextContent('gh_missing (409)');
    expect(screen.getByTestId('pr-title-input')).toHaveValue('标题');
    expect(screen.getByTestId('pr-body-input')).toHaveValue('正文');
    expect(screen.getByTestId('pr-base-input')).toHaveValue('main');
    expect(screen.getByTestId('pr-submit')).not.toBeDisabled();
    expect(screen.getByTestId('pr-submit')).toHaveTextContent('创建 PR');
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.queryByTestId('pr-success')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(await screen.findByTestId('pr-success')).toBeInTheDocument();
    expect(api.createPr).toHaveBeenCalledTimes(2);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('非 http(s) URL 不生成可点击链接', async () => {
    vi.mocked(api.createPr).mockResolvedValueOnce({
      ok: true,
      url: 'javascript:alert(1)'
    });
    render(<CreatePrDialog open codeRunId="cr-1" defaultTitle="安全测试" onClose={vi.fn()} />);

    fireEvent.click(screen.getByTestId('pr-submit'));

    expect(await screen.findByTestId('pr-success')).toHaveTextContent(
      'PR 已创建，请在 GitHub 查看'
    );
    expect(screen.queryByTestId('pr-result-link')).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it('取消后重新打开会重置输入、错误与成功状态且不自动提交', async () => {
    vi.mocked(api.createPr).mockRejectedValueOnce(
      Object.assign(new Error('pr_failed (409)：gh pr create failed'), {
        code: 'pr_failed',
        status: 409
      })
    );
    const onClose = vi.fn();
    const { rerender } = render(
      <CreatePrDialog
        open
        codeRunId="cr-1"
        branch="feature/one"
        defaultTitle="初始标题"
        defaultBody="初始正文"
        onClose={onClose}
      />
    );

    fireEvent.change(screen.getByTestId('pr-title-input'), { target: { value: '已修改' } });
    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(await screen.findByTestId('pr-error')).toHaveTextContent('创建 PR 失败');
    fireEvent.click(screen.getByTestId('pr-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <CreatePrDialog
        open={false}
        codeRunId="cr-1"
        branch="feature/one"
        defaultTitle="初始标题"
        defaultBody="初始正文"
        onClose={onClose}
      />
    );
    rerender(
      <CreatePrDialog
        open
        codeRunId="cr-1"
        branch="feature/one"
        defaultTitle="初始标题"
        defaultBody="初始正文"
        onClose={onClose}
      />
    );

    expect(await screen.findByTestId('pr-title-input')).toHaveValue('初始标题');
    expect(screen.getByTestId('pr-body-input')).toHaveValue('初始正文');
    expect(screen.queryByTestId('pr-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pr-success')).not.toBeInTheDocument();
    expect(api.createPr).toHaveBeenCalledTimes(1);
  });
});
