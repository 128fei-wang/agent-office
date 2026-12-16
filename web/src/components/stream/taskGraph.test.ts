import { describe, expect, it } from 'vitest';
import type { Task } from '../../api/types';
import { buildTaskGraph, taskStatusTone } from './taskGraph';

function task(id: string, title: string, deps: string[] = [], extra: Partial<Task> = {}): Task {
  return {
    id,
    title,
    status: 'pending',
    deps,
    ...extra
  };
}

function layerIds(tasks: Task[]): string[][] {
  return buildTaskGraph(tasks).layers.map((layer) => layer.map((node) => node.id));
}

describe('buildTaskGraph', () => {
  it('returns empty structures for missing input', () => {
    expect(buildTaskGraph(undefined)).toEqual({
      nodes: [],
      edges: [],
      layers: [],
      cycles: [],
      missingDependencies: []
    });
    expect(buildTaskGraph([]).layers).toEqual([]);
  });

  it('places independent tasks on the first layer', () => {
    const graph = buildTaskGraph([task('a', '任务 A'), task('b', '任务 B')]);
    expect(layerIds([task('a', '任务 A'), task('b', '任务 B')])).toEqual([['a', 'b']]);
    expect(graph.nodes.map((node) => node.layer)).toEqual([0, 0]);
    expect(graph.edges).toEqual([]);
  });

  it('assigns a linear dependency chain one layer per hop', () => {
    const tasks = [task('a', 'A'), task('b', 'B', ['a']), task('c', 'C', ['b'])];
    const graph = buildTaskGraph(tasks);
    expect(layerIds(tasks)).toEqual([['a'], ['b'], ['c']]);
    expect(graph.edges.map((edge) => edge.id)).toEqual(['a->b', 'b->c']);
  });

  it('keeps forked dependents on the same layer', () => {
    const tasks = [task('a', 'A'), task('b', 'B', ['a']), task('c', 'C', ['a'])];
    expect(layerIds(tasks)).toEqual([['a'], ['b', 'c']]);
  });

  it('computes the longest path through a diamond graph', () => {
    const tasks = [
      task('a', 'A'),
      task('b', 'B', ['a']),
      task('c', 'C', ['a']),
      task('d', 'D', ['b', 'c'])
    ];
    const graph = buildTaskGraph(tasks);
    expect(layerIds(tasks)).toEqual([['a'], ['b', 'c'], ['d']]);
    expect(graph.edges).toHaveLength(4);
    expect(graph.edges.some((edge) => edge.id === 'b->d')).toBe(true);
    expect(graph.nodes.find((node) => node.id === 'd')?.layer).toBe(2);
  });

  it('supports multiple roots that converge on one task', () => {
    const tasks = [task('a', 'A'), task('b', 'B'), task('c', 'C', ['a', 'b'])];
    expect(layerIds(tasks)).toEqual([['a', 'b'], ['c']]);
  });

  it('records missing dependencies without creating fake nodes or edges', () => {
    const tasks = [task('a', 'A', ['missing-upstream'])];
    const graph = buildTaskGraph(tasks);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({
      id: 'a',
      layer: 0,
      knownDeps: [],
      missingDeps: ['missing-upstream']
    });
    expect(graph.edges).toEqual([]);
    expect(graph.missingDependencies).toEqual([{ taskId: 'a', dep: 'missing-upstream' }]);
  });

  it('marks a self-loop as a cycle without recursion failure', () => {
    const tasks = [task('a', '自依赖', ['a'])];
    const graph = buildTaskGraph(tasks);
    expect(graph.nodes[0].inCycle).toBe(true);
    expect(graph.cycles).toEqual([{ id: 'cycle-1', taskIds: ['a'], selfLoop: true }]);
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0].kind).toBe('cycle');
  });

  it('puts every member of a multi-node cycle on one shared layer', () => {
    const tasks = [
      task('root', '前置'),
      task('a', '环 A', ['c', 'root']),
      task('b', '环 B', ['a']),
      task('c', '环 C', ['b']),
      task('tail', '后置', ['c'])
    ];
    const graph = buildTaskGraph(tasks);
    expect(layerIds(tasks)).toEqual([['root'], ['a', 'b', 'c'], ['tail']]);
    expect(graph.cycles).toEqual([{ id: 'cycle-1', taskIds: ['a', 'b', 'c'], selfLoop: false }]);
    expect(graph.nodes.filter((node) => node.inCycle).map((node) => node.id)).toEqual([
      'a',
      'b',
      'c'
    ]);
    expect(graph.edges.find((edge) => edge.id === 'a->b')?.kind).toBe('cycle');
    expect(graph.edges.find((edge) => edge.id === 'root->a')?.kind).toBe('dependency');
    expect(graph.edges.find((edge) => edge.id === 'c->tail')?.kind).toBe('dependency');
  });

  it('preserves very long titles for CSS truncation and native title text', () => {
    const longTitle = '超长标题'.repeat(180);
    const graph = buildTaskGraph([task('long', longTitle)]);
    expect(graph.nodes[0].title).toBe(longTitle);
    expect(graph.nodes[0].title.length).toBeGreaterThan(600);
  });

  it('supports dependsOn, duplicate task ids, dispatch counts, and winner metadata', () => {
    const graph = buildTaskGraph([
      task('a', 'A'),
      task('a', '重复任务'),
      task('b', 'B', [], {
        dependsOn: ['a'],
        dispatchIds: ['d-1', 'd-2'],
        dispatchCount: 3,
        winnerDispatchId: 'd-2'
      })
    ]);
    expect(graph.nodes.map((node) => node.id)).toEqual(['a', 'b']);
    expect(graph.nodes.find((node) => node.id === 'a')?.title).toBe('A');
    expect(graph.nodes.find((node) => node.id === 'b')).toMatchObject({
      layer: 1,
      knownDeps: ['a'],
      dispatchCount: 3,
      winnerDispatchId: 'd-2'
    });
  });

  it('maps every known task status to a token tone', () => {
    expect(taskStatusTone('pending')).toBe('warning');
    expect(taskStatusTone('queued')).toBe('warning');
    expect(taskStatusTone('running')).toBe('accent');
    expect(taskStatusTone('dispatched')).toBe('accent');
    expect(taskStatusTone('review')).toBe('purple');
    expect(taskStatusTone('done')).toBe('success');
    expect(taskStatusTone('failed')).toBe('danger');
    expect(taskStatusTone('stopped')).toBe('muted');
  });
});
