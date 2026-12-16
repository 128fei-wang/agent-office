import type { Task } from '../../api/types';

export type TaskStatusTone = 'accent' | 'warning' | 'success' | 'danger' | 'purple' | 'muted';

export interface TaskGraphNode {
  id: string;
  title: string;
  status: string;
  task: Task;
  deps: string[];
  knownDeps: string[];
  missingDeps: string[];
  layer: number;
  inCycle: boolean;
  cycleId?: string;
  dispatchCount: number;
  winnerDispatchId: string;
  originalIndex: number;
}

export interface TaskGraphEdge {
  id: string;
  from: string;
  to: string;
  kind: 'dependency' | 'cycle';
}

export interface TaskGraphCycle {
  id: string;
  taskIds: string[];
  selfLoop: boolean;
}

export interface TaskGraphMissingDependency {
  taskId: string;
  dep: string;
}

export interface TaskGraph {
  nodes: TaskGraphNode[];
  edges: TaskGraphEdge[];
  layers: TaskGraphNode[][];
  cycles: TaskGraphCycle[];
  missingDependencies: TaskGraphMissingDependency[];
}

interface CandidateNode {
  id: string;
  title: string;
  status: string;
  task: Task;
  deps: string[];
  originalIndex: number;
}

function trimmed(value: unknown): string {
  return String(value ?? '').trim();
}

function readDependencyList(task: Task): string[] {
  const sources = [task.deps, task.dependsOn, task.dependencies];
  const deps: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (!Array.isArray(source)) continue;
    for (const item of source) {
      const dep = trimmed(item);
      if (!dep || seen.has(dep)) continue;
      seen.add(dep);
      deps.push(dep);
    }
  }
  return deps;
}

function readDispatchCount(task: Task): number {
  const ids = new Set<string>();
  if (Array.isArray(task.dispatchIds)) {
    for (const id of task.dispatchIds) {
      const value = trimmed(id);
      if (value) ids.add(value);
    }
  }
  if (Array.isArray(task.dispatches)) {
    for (const dispatch of task.dispatches) {
      if (typeof dispatch === 'string') {
        const value = trimmed(dispatch);
        if (value) ids.add(value);
        continue;
      }
      if (dispatch && typeof dispatch === 'object' && 'id' in dispatch) {
        const value = trimmed((dispatch as { id?: unknown }).id);
        if (value) ids.add(value);
      }
    }
  }
  const declared = Number(task.dispatchCount);
  const declaredCount = Number.isFinite(declared) ? Math.max(0, Math.floor(declared)) : 0;
  return Math.max(ids.size, declaredCount);
}

export function taskStatusTone(status: string): TaskStatusTone {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'done' || normalized === 'completed') return 'success';
  if (normalized === 'review') return 'purple';
  if (normalized === 'failed') return 'danger';
  if (normalized === 'pending' || normalized === 'queued' || normalized === 'blocked') {
    return 'warning';
  }
  if (
    normalized === 'running' ||
    normalized === 'starting' ||
    normalized === 'dispatched' ||
    normalized === 'racing'
  ) {
    return 'accent';
  }
  return 'muted';
}

export function buildTaskGraph(tasks?: readonly Task[] | null): TaskGraph {
  const candidates: CandidateNode[] = [];
  const candidateById = new Map<string, CandidateNode>();

  for (const [originalIndex, task] of (Array.isArray(tasks) ? tasks : []).entries()) {
    if (!task || typeof task !== 'object') continue;
    const id = trimmed(task.id);
    if (!id || candidateById.has(id)) continue;
    const title = trimmed(task.title).replace(/\s+/g, ' ').trim() || id || '未命名任务';
    const candidate: CandidateNode = {
      id,
      title,
      status: trimmed(task.status) || 'pending',
      task,
      deps: readDependencyList(task),
      originalIndex
    };
    candidates.push(candidate);
    candidateById.set(id, candidate);
  }

  if (!candidates.length) {
    return { nodes: [], edges: [], layers: [], cycles: [], missingDependencies: [] };
  }

  const knownIds = new Set(candidates.map((candidate) => candidate.id));
  const selfLoops = new Set<string>();
  const knownDepsByTask = new Map<string, string[]>();
  const missingDepsByTask = new Map<string, string[]>();
  const missingDependencies: TaskGraphMissingDependency[] = [];
  const rawEdges: Array<{ from: string; to: string }> = [];
  const edgeKeys = new Set<string>();
  const outgoing = new Map<string, string[]>();

  for (const candidate of candidates) {
    const knownDeps: string[] = [];
    const missingDeps: string[] = [];
    for (const dep of candidate.deps) {
      if (dep === candidate.id) selfLoops.add(candidate.id);
      if (!knownIds.has(dep)) {
        missingDeps.push(dep);
        missingDependencies.push({ taskId: candidate.id, dep });
        continue;
      }
      knownDeps.push(dep);
      const edgeKey = `${dep}\u0000${candidate.id}`;
      if (edgeKeys.has(edgeKey)) continue;
      edgeKeys.add(edgeKey);
      rawEdges.push({ from: dep, to: candidate.id });
      const row = outgoing.get(dep) || [];
      row.push(candidate.id);
      outgoing.set(dep, row);
    }
    knownDepsByTask.set(candidate.id, knownDeps);
    missingDepsByTask.set(candidate.id, missingDeps);
  }

  // Tarjan's algorithm keeps cycles bounded and gives every cyclic component one shared layer.
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const componentMembers: string[][] = [];

  function strongConnect(id: string): void {
    indices.set(id, nextIndex);
    lowLinks.set(id, nextIndex);
    nextIndex += 1;
    stack.push(id);
    onStack.add(id);

    for (const next of outgoing.get(id) || []) {
      if (!indices.has(next)) {
        strongConnect(next);
        lowLinks.set(id, Math.min(lowLinks.get(id)!, lowLinks.get(next)!));
      } else if (onStack.has(next)) {
        lowLinks.set(id, Math.min(lowLinks.get(id)!, indices.get(next)!));
      }
    }

    if (lowLinks.get(id) !== indices.get(id)) return;
    const members: string[] = [];
    while (stack.length) {
      const current = stack.pop()!;
      onStack.delete(current);
      members.push(current);
      if (current === id) break;
    }
    componentMembers.push(members);
  }

  for (const candidate of candidates) {
    if (!indices.has(candidate.id)) strongConnect(candidate.id);
  }

  const componentIndexByNode = new Map<string, number>();
  const cyclicComponent = new Set<number>();
  componentMembers.forEach((members, index) => {
    for (const id of members) componentIndexByNode.set(id, index);
    if (members.length > 1 || (members.length === 1 && selfLoops.has(members[0]))) {
      cyclicComponent.add(index);
    }
  });

  const componentDependencies = new Map<number, Set<number>>();
  const componentDependents = new Map<number, Set<number>>();
  for (const edge of rawEdges) {
    const fromComponent = componentIndexByNode.get(edge.from)!;
    const toComponent = componentIndexByNode.get(edge.to)!;
    if (fromComponent === toComponent) continue;
    const dependencies = componentDependencies.get(toComponent) || new Set<number>();
    dependencies.add(fromComponent);
    componentDependencies.set(toComponent, dependencies);
    const dependents = componentDependents.get(fromComponent) || new Set<number>();
    dependents.add(toComponent);
    componentDependents.set(fromComponent, dependents);
  }

  const componentOrder = (component: number): number => {
    const members = componentMembers[component] || [];
    return Math.min(
      ...members.map((id) => candidateById.get(id)?.originalIndex ?? Number.MAX_SAFE_INTEGER)
    );
  };
  const indegree = new Map<number, number>();
  for (let index = 0; index < componentMembers.length; index += 1) {
    indegree.set(index, componentDependencies.get(index)?.size || 0);
  }
  const queue = Array.from(indegree.entries())
    .filter(([, count]) => count === 0)
    .map(([component]) => component)
    .sort((left, right) => componentOrder(left) - componentOrder(right));
  const layerByComponent = new Map<number, number>();

  while (queue.length) {
    const component = queue.shift()!;
    const layer = layerByComponent.get(component) || 0;
    for (const dependent of componentDependents.get(component) || []) {
      layerByComponent.set(dependent, Math.max(layerByComponent.get(dependent) || 0, layer + 1));
      const remaining = (indegree.get(dependent) || 1) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) {
        queue.push(dependent);
        queue.sort((left, right) => componentOrder(left) - componentOrder(right));
      }
    }
  }

  const cycles: TaskGraphCycle[] = componentMembers
    .map((_, index) => index)
    .filter((index) => cyclicComponent.has(index))
    .sort((left, right) => componentOrder(left) - componentOrder(right))
    .map((component, index) => {
      const taskIds = (componentMembers[component] || []).slice().sort((left, right) => {
        return (
          (candidateById.get(left)?.originalIndex ?? 0) -
          (candidateById.get(right)?.originalIndex ?? 0)
        );
      });
      return {
        id: `cycle-${index + 1}`,
        taskIds,
        selfLoop: taskIds.length === 1
      };
    });

  const cycleByComponent = new Map<number, TaskGraphCycle>();
  for (const component of componentMembers.keys()) {
    if (!cyclicComponent.has(component)) continue;
    const cycleId = `cycle-${
      Array.from(cyclicComponent)
        .sort((left, right) => componentOrder(left) - componentOrder(right))
        .indexOf(component) + 1
    }`;
    const cycle = cycles.find((row) => row.id === cycleId);
    if (cycle) cycleByComponent.set(component, cycle);
  }

  const nodes: TaskGraphNode[] = candidates.map((candidate) => {
    const component = componentIndexByNode.get(candidate.id)!;
    const cycle = cycleByComponent.get(component);
    return {
      id: candidate.id,
      title: candidate.title,
      status: candidate.status,
      task: candidate.task,
      deps: candidate.deps,
      knownDeps: knownDepsByTask.get(candidate.id) || [],
      missingDeps: missingDepsByTask.get(candidate.id) || [],
      layer: layerByComponent.get(component) || 0,
      inCycle: Boolean(cycle),
      cycleId: cycle?.id,
      dispatchCount: readDispatchCount(candidate.task),
      winnerDispatchId: trimmed(candidate.task.winnerDispatchId),
      originalIndex: candidate.originalIndex
    };
  });

  const edges: TaskGraphEdge[] = rawEdges.map((edge) => ({
    id: `${edge.from}->${edge.to}`,
    from: edge.from,
    to: edge.to,
    kind:
      componentIndexByNode.get(edge.from) === componentIndexByNode.get(edge.to)
        ? 'cycle'
        : 'dependency'
  }));

  nodes.sort((left, right) => left.layer - right.layer || left.originalIndex - right.originalIndex);
  const layerCount = nodes.reduce((maximum, node) => Math.max(maximum, node.layer + 1), 0);
  const layers: TaskGraphNode[][] = Array.from({ length: layerCount }, () => []);
  for (const node of nodes) layers[node.layer]?.push(node);

  return { nodes, edges, layers, cycles, missingDependencies };
}
