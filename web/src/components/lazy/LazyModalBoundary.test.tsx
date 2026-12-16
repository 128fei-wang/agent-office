import { lazy, type ReactElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LazyModalBoundary } from './LazyModalBoundary';

afterEach(cleanup);

describe('LazyModalBoundary', () => {
  it('关闭时不渲染也不加载懒组件', () => {
    const load = vi.fn(async () => ({ default: () => <div>已加载</div> }));
    const LazyComponent = lazy(load);

    const view = render(
      <LazyModalBoundary open={false}>
        <LazyComponent />
      </LazyModalBoundary>
    );

    expect(load).not.toHaveBeenCalled();
    expect(view.container).toBeEmptyDOMElement();
  });

  it('打开后等待加载完成，过程中不渲染占位内容', async () => {
    let resolveModule!: (module: { default: () => ReactElement }) => void;
    const load = vi.fn(
      () =>
        new Promise<{ default: () => ReactElement }>((resolve) => {
          resolveModule = resolve;
        })
    );
    const LazyComponent = lazy(load);

    const view = render(
      <LazyModalBoundary open>
        <LazyComponent />
      </LazyModalBoundary>
    );

    expect(load).toHaveBeenCalledTimes(1);
    expect(view.container).toBeEmptyDOMElement();

    await act(async () => {
      resolveModule({ default: () => <div>按需加载完成</div> });
    });

    expect(await screen.findByText('按需加载完成')).toBeInTheDocument();
  });
});
