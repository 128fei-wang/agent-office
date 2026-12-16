import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Task } from '../../api/types';
import { TaskDag } from './TaskDag';

function task(id: string, title: string, deps: string[] = [], extra: Partial<Task> = {}): Task {
  return { id, title, status: 'pending', deps, ...extra };
}

describe('TaskDag', () => {
  it('renders status text, truncation titles, worker counts, and winner markers for nodes', () => {
    const longTitle = `超长任务标题${'持续描述'.repeat(80)}`;
    render(
      <TaskDag
        tasks={[
          task('running', longTitle, [], {
            status: 'running',
            dispatchIds: ['dispatch-1', 'dispatch-2'],
            winnerDispatchId: 'dispatch-2'
          }),
          task('review', '等待验收', [], { status: 'review' }),
          task('failed', '执行失败', [], { status: 'failed' }),
          task('stopped', '主动停止', [], { status: 'stopped' })
        ]}
      />
    );

    const nodes = screen.getAllByTestId('task-dag-node');
    expect(nodes).toHaveLength(4);
    const running = nodes.find((node) => node.getAttribute('data-task-id') === 'running')!;
    expect(running).toHaveAttribute('title', longTitle);
    expect(running).toHaveAccessibleName(new RegExp('状态 运行中'));
    expect(running).toHaveAccessibleName(/依赖 0 项/);
    expect(within(running).getByText('运行中')).toBeInTheDocument();
    expect(within(running).getByText('2 个 Worker')).toBeInTheDocument();
    expect(within(running).getByText('已选定')).toHaveAttribute('title', 'dispatch-2');

    expect(screen.getByText('待验收')).toBeInTheDocument();
    expect(screen.getByText('失败')).toBeInTheDocument();
    expect(screen.getByText('已停止')).toBeInTheDocument();
  });

  it('draws directed dependency edges and layer positions', () => {
    const { container } = render(
      <TaskDag tasks={[task('a', '需求'), task('b', '实现', ['a']), task('c', '验收', ['b'])]} />
    );

    const firstEdge = container.querySelector('[data-edge="a->b"]');
    expect(firstEdge).not.toBeNull();
    expect(firstEdge).toHaveAttribute('data-edge-kind', 'dependency');
    expect(firstEdge?.getAttribute('marker-end')).toContain('url(#ao-dag-arrow-');
    expect(container.querySelector('[data-edge="b->c"]')).not.toBeNull();
    expect(container.querySelector('[data-edge="a->c"]')).toBeNull();
    expect(screen.getByText('第 1 层')).toBeInTheDocument();
    expect(screen.getByText('第 2 层')).toBeInTheDocument();
    expect(screen.getByText('第 3 层')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /实现，状态 等待中，依赖 1 项/ })).toHaveAttribute(
      'data-layer',
      '1'
    );
  });

  it('selects nodes by click and keyboard and shows dependency details', () => {
    render(
      <TaskDag
        tasks={[
          task('a', '设计接口', [], {
            status: 'done',
            spec: '输出 **接口契约**',
            result: '`GET /tasks` 已就绪'
          }),
          task('b', '实现功能', ['a'], {
            status: 'failed',
            spec: '实现流内 DAG',
            result: '部分完成',
            error: '构建失败',
            winnerDispatchId: 'winner-1'
          })
        ]}
      />
    );

    const first = screen.getByRole('button', { name: /设计接口/ });
    expect(first).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('task-dag-detail')).not.toBeInTheDocument();

    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    let detail = screen.getByTestId('task-dag-detail');
    expect(detail).toHaveAttribute('data-task-id', 'a');
    expect(within(detail).getByText('接口契约').tagName).toBe('STRONG');
    expect(within(detail).getByText('GET /tasks').tagName).toBe('CODE');

    const second = screen.getByRole('button', { name: /实现功能/ });
    second.focus();
    fireEvent.keyDown(second, { key: 'Enter' });
    expect(second).toHaveFocus();
    expect(second).toHaveAttribute('aria-pressed', 'true');
    detail = screen.getByTestId('task-dag-detail');
    expect(detail).toHaveAttribute('data-task-id', 'b');
    expect(detail).toHaveTextContent('构建失败');
    expect(detail).toHaveTextContent('winner-1');
    expect(detail).toHaveTextContent('设计接口');

    const firstAgain = screen.getByRole('button', { name: /设计接口/ });
    fireEvent.keyDown(firstAgain, { key: ' ' });
    expect(screen.getByTestId('task-dag-detail')).toHaveAttribute('data-task-id', 'a');
  });

  it('tolerates multi-node cycles, self-loops, and missing dependencies', () => {
    const { container } = render(
      <TaskDag
        tasks={[
          task('a', '环内 A', ['c', 'ghost']),
          task('b', '环内 B', ['a']),
          task('c', '环内 C', ['b']),
          task('self', '自循环', ['self'])
        ]}
      />
    );

    const nodes = screen.getAllByTestId('task-dag-node');
    expect(nodes).toHaveLength(4);
    for (const id of ['a', 'b', 'c', 'self']) {
      const node = container.querySelector(`[data-task-id="${id}"]`) as HTMLElement;
      expect(node).toHaveAttribute('data-layer', '0');
      expect(within(node).getByText('环')).toBeInTheDocument();
    }
    expect(screen.getByTestId('task-dag-cycle-note')).toHaveTextContent('2 处依赖环');
    expect(screen.getByTestId('task-dag-missing-note')).toHaveTextContent('1 项依赖');
    expect(container.querySelector('[data-edge="a->b"]')).toHaveAttribute(
      'data-edge-kind',
      'cycle'
    );

    fireEvent.click(screen.getByRole('button', { name: /环内 A/ }));
    const detail = screen.getByTestId('task-dag-detail');
    expect(detail).toHaveTextContent('ghost');
    expect(detail).toHaveTextContent('缺失依赖');
  });

  it('keeps a 390px container as an internal horizontal scroller for a wide DAG', () => {
    render(
      <div style={{ width: 390 }}>
        <TaskDag
          tasks={[task('a', '第一层'), task('b', '第二层', ['a']), task('c', '第三层', ['b'])]}
        />
      </div>
    );

    const scroll = screen.getByTestId('task-dag-scroll');
    expect(scroll).toHaveClass('ao-task-dag-scroll');
    expect(scroll).toHaveAttribute('role', 'region');
    expect(scroll).toHaveAttribute('tabindex', '0');
    expect(scroll).toHaveAccessibleName('任务依赖图，可横向滚动');
    const canvas = scroll.firstElementChild as HTMLElement;
    expect(parseFloat(canvas.style.width)).toBeGreaterThan(390);
  });

  it('provides an accessible text list and never injects raw HTML', () => {
    const { container } = render(
      <TaskDag
        tasks={[
          task('a', '<img src=x onerror="alert(1)">', [], {
            status: 'running',
            spec: '<script>alert(1)</script>',
            result: '<iframe src="javascript:alert(2)"></iframe>',
            dispatchIds: ['d-1'],
            winnerDispatchId: 'd-1'
          })
        ]}
      />
    );

    const fallback = screen.getByRole('list', { name: '任务依赖文字清单' });
    expect(fallback.tagName).toBe('UL');
    expect(fallback).toHaveTextContent('<img src=x onerror="alert(1)">');
    expect(fallback).toHaveTextContent('状态 运行中');
    expect(fallback).toHaveTextContent('获胜 dispatch d-1');

    fireEvent.click(screen.getByRole('button', { name: /img src=x/ }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container).toHaveTextContent('<script>alert(1)</script>');

    const source = readFileSync('src/components/stream/TaskDag.tsx', 'utf8');
    expect(source).not.toContain('dangerouslySetInnerHTML');
  });
});
