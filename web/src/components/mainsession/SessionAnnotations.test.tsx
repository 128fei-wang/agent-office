import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionAnnotations } from './SessionAnnotations';
import type { SessionAnnotation } from './annotationUtils';

function makeAnnotation(overrides: Partial<SessionAnnotation> = {}): SessionAnnotation {
  return {
    id: 'ann-1',
    file: 'src/app.ts',
    line: 10,
    lineEnd: 10,
    lineContent: '10 | const value = 1;',
    body: '这里需要处理空值',
    status: 'open',
    createdAt: '2026-12-19T09:00:00Z',
    sentAt: '',
    requestId: '',
    ...overrides
  };
}

function deferred<T>() {
  let resolveValue!: (value: T) => void;
  let rejectValue!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });
  return { promise, resolve: resolveValue, reject: rejectValue };
}

function renderPanel(overrides: Partial<ComponentProps<typeof SessionAnnotations>> = {}) {
  const props: ComponentProps<typeof SessionAnnotations> = {
    annotations: [],
    onAdd: vi.fn(),
    onResolve: vi.fn(),
    onDelete: vi.fn(),
    onSend: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<SessionAnnotations {...props} />)
  };
}

const anchor = {
  file: 'src/app.ts',
  line: 12,
  lineEnd: 15,
  lineContent: '12 | const value = 1;'
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('SessionAnnotations', () => {
  it('空态显示标题、计数、无锚点提示、禁用按钮与空列表文案', () => {
    renderPanel();

    expect(screen.getByTestId('session-annotations')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '行内批注' })).toBeInTheDocument();
    expect(screen.getByTestId('annotations-count-open')).toHaveTextContent('待发送 0');
    expect(screen.getByTestId('annotations-count-sent')).toHaveTextContent('已发送 0');
    expect(screen.getByTestId('annotations-count-resolved')).toHaveTextContent('已解决 0');

    const send = screen.getByTestId('annotations-send');
    expect(send).toHaveTextContent('发送给主 Agent');
    expect(send).toBeDisabled();

    expect(screen.getByTestId('annotations-anchor-hint')).toHaveTextContent(
      '在 diff 行上点击选择要批注的位置'
    );
    const input = screen.getByTestId('annotations-input');
    expect(input).toHaveAttribute('maxlength', '2000');
    expect(input).toHaveAttribute('placeholder', '写下这条批注…');
    expect(screen.getByTestId('annotations-add')).toBeDisabled();
    expect(screen.getByTestId('annotations-empty')).toHaveTextContent('还没有批注');
  });

  it('有锚点时展示锚点，添加调用 onAdd 并传入正确参数，成功后清空输入', () => {
    const onAdd = vi.fn();
    renderPanel({ draftAnchor: anchor, onAdd });

    expect(screen.getByTestId('annotations-anchor')).toHaveTextContent('src/app.ts:12-15');
    expect(screen.queryByTestId('annotations-anchor-hint')).not.toBeInTheDocument();

    const input = screen.getByTestId('annotations-input');
    const add = screen.getByTestId('annotations-add');
    expect(add).toBeDisabled();

    fireEvent.change(input, { target: { value: '  修复这里的空值  ' } });
    expect(add).toBeEnabled();
    fireEvent.click(add);

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith({
      file: 'src/app.ts',
      line: 12,
      lineEnd: 15,
      lineContent: '12 | const value = 1;',
      body: '修复这里的空值'
    });
    expect(input).toHaveValue('');
    expect(screen.getByTestId('annotations-char-count')).toHaveTextContent('0/2000');
  });

  it('锚点没有 lineEnd/lineContent 时只传基础字段', () => {
    const onAdd = vi.fn();
    renderPanel({ draftAnchor: { file: 'src/b.ts', line: 7 }, onAdd });

    expect(screen.getByTestId('annotations-anchor')).toHaveTextContent('src/b.ts:7');
    fireEvent.change(screen.getByTestId('annotations-input'), { target: { value: '补充测试' } });
    fireEvent.click(screen.getByTestId('annotations-add'));

    expect(onAdd).toHaveBeenCalledWith({ file: 'src/b.ts', line: 7, body: '补充测试' });
  });

  it('异步 onAdd 等待成功后再清空，禁用状态由 busy 控制', async () => {
    const pending = deferred<void>();
    const onAdd = vi.fn(() => pending.promise);
    renderPanel({ draftAnchor: anchor, onAdd });

    const input = screen.getByTestId('annotations-input');
    const add = screen.getByTestId('annotations-add');
    fireEvent.change(input, { target: { value: '异步批注' } });
    fireEvent.click(add);

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue('异步批注');
    expect(add).toBeEnabled();

    await act(async () => {
      pending.resolve(undefined);
      await pending.promise;
    });
    expect(input).toHaveValue('');
  });

  it('空白正文与超长正文不调用 onAdd 并显示中文错误', () => {
    const onAdd = vi.fn();
    renderPanel({ draftAnchor: anchor, onAdd });

    const input = screen.getByTestId('annotations-input');
    const add = screen.getByTestId('annotations-add');

    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByTestId('annotations-input-error')).toHaveTextContent('批注内容不能为空');
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(onAdd).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '正常正文' } });
    expect(screen.queryByTestId('annotations-input-error')).not.toBeInTheDocument();
    expect(add).toBeEnabled();

    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByTestId('annotations-input-error')).toHaveTextContent('批注内容不能为空');
    expect(add).toBeDisabled();

    fireEvent.change(input, { target: { value: 'x'.repeat(2001) } });
    expect(screen.getByTestId('annotations-input-error')).toHaveTextContent(
      '批注内容不能超过 2000 个字符'
    );
    expect(add).toBeDisabled();
    fireEvent.click(add);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('发送按钮显示待发送计数，点击调用 onSend', () => {
    const onSend = vi.fn();
    renderPanel({
      annotations: [
        makeAnnotation({ id: 'a', status: 'open' }),
        makeAnnotation({ id: 'b', status: 'open' }),
        makeAnnotation({ id: 'c', status: 'sent' }),
        makeAnnotation({ id: 'd', status: 'resolved' })
      ],
      onSend
    });

    expect(screen.getByTestId('annotations-count-open')).toHaveTextContent('待发送 2');
    expect(screen.getByTestId('annotations-count-sent')).toHaveTextContent('已发送 1');
    expect(screen.getByTestId('annotations-count-resolved')).toHaveTextContent('已解决 1');

    const send = screen.getByTestId('annotations-send');
    expect(send).toHaveTextContent('发送给主 Agent（2 条）');
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('没有待发送批注或 busy 时禁用发送按钮与其它操作', () => {
    const { rerender, props } = renderPanel({
      annotations: [
        makeAnnotation({ id: 's', status: 'sent' }),
        makeAnnotation({ id: 'r', status: 'resolved' })
      ],
      draftAnchor: anchor
    });

    const send = screen.getByTestId('annotations-send');
    expect(send).toHaveTextContent('发送给主 Agent');
    expect(send).toBeDisabled();

    rerender(
      <SessionAnnotations
        {...props}
        annotations={[makeAnnotation({ id: 'o', status: 'open' })]}
        draftAnchor={anchor}
        busy
      />
    );

    expect(screen.getByTestId('annotations-send')).toBeDisabled();
    expect(screen.getByTestId('annotations-add')).toBeDisabled();
    expect(screen.getByTestId('annotations-input')).toBeDisabled();
    expect(screen.getByTestId('annotations-delete-o')).toBeDisabled();
    expect(screen.getByTestId('annotations-resolve-o')).toBeDisabled();
  });

  it('列表按时间倒序展示徽标、锚点、正文与创建时间，并按状态提供操作', () => {
    const onResolve = vi.fn();
    const onDelete = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPanel({
      annotations: [
        makeAnnotation({
          id: 'old-open',
          status: 'open',
          file: 'src/old.ts',
          line: 3,
          lineEnd: 4,
          body: '第一行\n第二行',
          createdAt: '2026-12-19T08:00:00Z'
        }),
        makeAnnotation({
          id: 'mid-sent',
          status: 'sent',
          createdAt: '2026-12-19T09:00:00Z'
        }),
        makeAnnotation({
          id: 'new-resolved',
          status: 'resolved',
          createdAt: '2026-12-19T10:00:00Z'
        })
      ],
      onResolve,
      onDelete
    });

    const list = screen.getByTestId('annotations-list');
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('data-testid'))
    ).toEqual([
      'annotations-item-new-resolved',
      'annotations-item-mid-sent',
      'annotations-item-old-open'
    ]);

    expect(screen.getByTestId('annotations-item-anchor-old-open')).toHaveTextContent(
      'src/old.ts:3-4'
    );
    expect(screen.getByTestId('annotations-item-status-old-open')).toHaveTextContent('待发送');
    expect(screen.getByTestId('annotations-item-status-mid-sent')).toHaveTextContent('已发送');
    expect(screen.getByTestId('annotations-item-status-new-resolved')).toHaveTextContent('已解决');
    expect(screen.getByTestId('annotations-item-body-old-open').textContent).toBe('第一行\n第二行');
    expect(screen.getByTestId('annotations-item-created-old-open')).toHaveTextContent(
      '2026-12-19T08:00:00Z'
    );

    const openItem = screen.getByTestId('annotations-item-old-open');
    expect(within(openItem).getByTestId('annotations-resolve-old-open')).toHaveTextContent(
      '标记已解决'
    );
    expect(within(openItem).getByTestId('annotations-delete-old-open')).toHaveTextContent('删除');

    const sentItem = screen.getByTestId('annotations-item-mid-sent');
    expect(within(sentItem).queryByTestId('annotations-resolve-mid-sent')).not.toBeInTheDocument();
    expect(within(sentItem).getByTestId('annotations-delete-mid-sent')).toBeInTheDocument();

    const resolvedItem = screen.getByTestId('annotations-item-new-resolved');
    expect(
      within(resolvedItem).queryByTestId('annotations-resolve-new-resolved')
    ).not.toBeInTheDocument();
    expect(within(resolvedItem).getByTestId('annotations-delete-new-resolved')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('annotations-resolve-old-open'));
    expect(onResolve).toHaveBeenCalledWith('old-open');
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('annotations-delete-mid-sent'));
    expect(onDelete).toHaveBeenCalledWith('mid-sent');

    fireEvent.click(screen.getByTestId('annotations-delete-new-resolved'));
    expect(onDelete).toHaveBeenCalledWith('new-resolved');
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('loading 时显示加载中且不显示空态', () => {
    renderPanel({ loading: true });

    expect(screen.getByTestId('annotations-loading')).toHaveTextContent('加载中…');
    expect(screen.queryByTestId('annotations-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('annotations-list')).not.toBeInTheDocument();
  });

  it('error 时显示错误文本，点击重试调用 onRetry', () => {
    const onRetry = vi.fn();
    renderPanel({ error: '加载批注失败，请稍后重试', onRetry });

    expect(screen.getByTestId('annotations-error')).toHaveTextContent('加载批注失败，请稍后重试');
    expect(screen.queryByTestId('annotations-empty')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('annotations-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('error 且没有 onRetry 时不显示重试按钮', () => {
    renderPanel({ error: '加载批注失败' });

    expect(screen.getByTestId('annotations-error')).toHaveTextContent('加载批注失败');
    expect(screen.queryByTestId('annotations-retry')).not.toBeInTheDocument();
  });
});
