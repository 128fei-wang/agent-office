import { memo, useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import type { Task } from '../../api/types';
import { excerpt, statusLabel } from '../../utils/format';
import { MarkdownMessage } from './MarkdownMessage';
import { structurallyEqual } from './memoCompare';
import {
  buildTaskGraph,
  taskStatusTone,
  type TaskGraph,
  type TaskGraphEdge,
  type TaskGraphNode
} from './taskGraph';

const NODE_WIDTH = 220;
const NODE_HEIGHT = 108;
const COLUMN_GAP = 88;
const ROW_GAP = 18;
const CANVAS_PADDING = 12;
const LAYER_LABEL_HEIGHT = 24;
const EDGE_GUTTER = 44;
const BOTTOM_GUTTER = 32;

interface PositionedNode extends TaskGraphNode {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DagLayout {
  nodes: PositionedNode[];
  positions: Map<string, PositionedNode>;
  width: number;
  height: number;
}

export interface TaskDagProps {
  tasks: readonly Task[] | null | undefined;
  selectedTaskId?: string | null;
  onSelectTask?: (taskId: string) => void;
  totalTaskCount?: number;
}

function layoutGraph(graph: TaskGraph): DagLayout {
  const positions = new Map<string, PositionedNode>();
  const nodes: PositionedNode[] = [];
  let maximumRows = 0;

  graph.layers.forEach((layerNodes, layerIndex) => {
    const x = CANVAS_PADDING + layerIndex * (NODE_WIDTH + COLUMN_GAP);
    maximumRows = Math.max(maximumRows, layerNodes.length);
    layerNodes.forEach((node, rowIndex) => {
      const positioned: PositionedNode = {
        ...node,
        x,
        y: CANVAS_PADDING + LAYER_LABEL_HEIGHT + rowIndex * (NODE_HEIGHT + ROW_GAP),
        width: NODE_WIDTH,
        height: NODE_HEIGHT
      };
      positions.set(node.id, positioned);
      nodes.push(positioned);
    });
  });

  const layerCount = graph.layers.length;
  const width = layerCount
    ? CANVAS_PADDING * 2 +
      layerCount * NODE_WIDTH +
      Math.max(0, layerCount - 1) * COLUMN_GAP +
      EDGE_GUTTER
    : 0;
  const height =
    maximumRows > 0
      ? CANVAS_PADDING * 2 +
        LAYER_LABEL_HEIGHT +
        maximumRows * NODE_HEIGHT +
        Math.max(0, maximumRows - 1) * ROW_GAP +
        BOTTOM_GUTTER
      : 0;

  return { nodes, positions, width, height };
}

function edgePath(
  edge: TaskGraphEdge,
  source: PositionedNode,
  target: PositionedNode,
  routingY: number
): string {
  if (source.id === target.id) {
    const startX = source.x + source.width - 28;
    const startY = source.y + 10;
    return `M ${startX} ${startY} C ${source.x + source.width - 2} ${
      source.y + 2
    }, ${source.x + source.width - 2} ${source.y + 36}, ${startX} ${source.y + 30}`;
  }

  if (source.layer === target.layer) {
    const startX = source.x + source.width;
    const startY = source.y + source.height / 2;
    const endX = target.x + target.width;
    const endY = target.y + target.height / 2;
    return `M ${startX} ${startY} C ${startX + 36} ${startY}, ${endX + 36} ${endY}, ${endX} ${endY}`;
  }

  const sourceRight = source.x + source.width;
  const targetLeft = target.x;
  const sourceY = source.y + source.height / 2;
  const targetY = target.y + target.height / 2;
  if (target.layer - source.layer > 1) {
    const exitX = sourceRight + 20;
    const entryX = targetLeft - 20;
    const radius = 10;
    return [
      `M ${sourceRight} ${sourceY}`,
      `C ${sourceRight + 10} ${sourceY}, ${exitX} ${sourceY}, ${exitX} ${sourceY + radius}`,
      `L ${exitX} ${routingY - radius}`,
      `Q ${exitX} ${routingY} ${exitX + radius} ${routingY}`,
      `L ${entryX - radius} ${routingY}`,
      `Q ${entryX} ${routingY} ${entryX} ${routingY - radius}`,
      `L ${entryX} ${targetY + radius}`,
      `Q ${entryX} ${targetY} ${targetLeft} ${targetY}`
    ].join(' ');
  }
  const curve = Math.max(36, Math.abs(targetLeft - sourceRight) / 2);
  return `M ${sourceRight} ${sourceY} C ${sourceRight + curve} ${sourceY}, ${
    targetLeft - curve
  } ${targetY}, ${targetLeft} ${targetY}`;
}

function taskText(value: unknown): string {
  return String(value ?? '').trim();
}

function TaskDagComponent({ tasks, selectedTaskId, onSelectTask, totalTaskCount }: TaskDagProps) {
  const markerId = `ao-dag-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [internalSelectedId, setInternalSelectedId] = useState('');
  const controlled = selectedTaskId !== undefined;
  const activeSelectedId = controlled ? String(selectedTaskId || '') : internalSelectedId;
  const graph = useMemo(() => buildTaskGraph(tasks), [tasks]);
  const layout = useMemo(() => layoutGraph(graph), [graph]);
  const routingY = layout.height - BOTTOM_GUTTER / 2;
  const nodeById = useMemo(
    () => new Map(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes]
  );
  const selectedNode = activeSelectedId ? nodeById.get(activeSelectedId) : undefined;

  useEffect(() => {
    if (controlled || !internalSelectedId) return;
    if (!nodeById.has(internalSelectedId)) setInternalSelectedId('');
  }, [controlled, internalSelectedId, nodeById]);

  if (!graph.nodes.length) return null;

  function selectNode(taskId: string) {
    if (!controlled) setInternalSelectedId(taskId);
    onSelectTask?.(taskId);
  }

  function handleNodeKeyDown(event: KeyboardEvent<HTMLButtonElement>, taskId: string) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    selectNode(taskId);
  }

  const selectedError = selectedNode ? taskText(selectedNode.task.error) : '';
  const selectedSpec = selectedNode ? taskText(selectedNode.task.spec) : '';
  const selectedResult = selectedNode ? taskText(selectedNode.task.result) : '';
  const selectedNote = selectedNode ? taskText(selectedNode.task.note) : '';
  const visibleTaskCount = graph.nodes.length;
  const truncatedTaskCount = Math.max(0, Number(totalTaskCount || 0) - visibleTaskCount);

  return (
    <div className="ao-task-dag" data-testid="task-dag">
      {graph.cycles.length || graph.missingDependencies.length || truncatedTaskCount ? (
        <div className="ao-task-dag-notes">
          {truncatedTaskCount ? (
            <p className="ao-task-dag-note" data-testid="task-dag-truncated-note">
              依赖图仅绘制前 {visibleTaskCount} / 共 {totalTaskCount}{' '}
              项任务，其余任务与依赖边未展开。
            </p>
          ) : null}
          {graph.cycles.length ? (
            <p className="ao-task-dag-note is-cycle" data-testid="task-dag-cycle-note">
              检测到 {graph.cycles.length} 处依赖环，环内任务已同层展示。
            </p>
          ) : null}
          {!truncatedTaskCount && graph.missingDependencies.length ? (
            <p className="ao-task-dag-note is-missing" data-testid="task-dag-missing-note">
              有 {graph.missingDependencies.length} 项依赖未出现在当前任务中。
            </p>
          ) : null}
        </div>
      ) : null}

      <div
        className="ao-task-dag-scroll"
        data-testid="task-dag-scroll"
        role="region"
        aria-label="任务依赖图，可横向滚动"
        tabIndex={0}
      >
        <div
          className="ao-task-dag-canvas"
          style={{
            width: `${layout.width}px`,
            minWidth: '100%',
            height: `${layout.height}px`
          }}
        >
          {graph.layers.map((_, layerIndex) => (
            <span
              key={`layer-${layerIndex}`}
              className="ao-dag-layer-label"
              aria-hidden="true"
              style={{
                left: `${CANVAS_PADDING + layerIndex * (NODE_WIDTH + COLUMN_GAP)}px`,
                top: '4px',
                width: `${NODE_WIDTH}px`
              }}
            >
              第 {layerIndex + 1} 层
            </span>
          ))}

          <svg
            className="ao-task-dag-edges"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${Math.max(layout.width, 1)} ${Math.max(layout.height, 1)}`}
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path className="ao-dag-arrowhead" d="M 0 0 L 10 5 L 0 10 z" />
              </marker>
            </defs>
            {graph.edges.map((edge) => {
              const source = layout.positions.get(edge.from);
              const target = layout.positions.get(edge.to);
              if (!source || !target) return null;
              return (
                <path
                  key={edge.id}
                  className={`ao-dag-edge${edge.kind === 'cycle' ? ' is-cycle' : ''}`}
                  data-edge={edge.id}
                  data-edge-kind={edge.kind}
                  d={edgePath(edge, source, target, routingY)}
                  markerEnd={`url(#${markerId})`}
                />
              );
            })}
          </svg>

          {layout.nodes.map((node) => {
            const tone = taskStatusTone(node.status);
            const dependencyCount = node.knownDeps.length + node.missingDeps.length;
            const selected = activeSelectedId === node.id;
            const ariaLabel = [
              node.title,
              `状态 ${statusLabel(node.status)}`,
              `依赖 ${dependencyCount} 项${node.missingDeps.length ? `（${node.missingDeps.length} 项缺失）` : ''}`,
              node.inCycle ? '处于依赖环' : '',
              node.dispatchCount ? `已派发 ${node.dispatchCount} 次` : '',
              node.winnerDispatchId ? '已有获胜 Worker' : ''
            ]
              .filter(Boolean)
              .join('，');
            return (
              <button
                key={node.id}
                type="button"
                className={`ao-dag-node is-${tone}${selected ? ' is-selected' : ''}`}
                style={{
                  left: `${node.x}px`,
                  top: `${node.y}px`,
                  width: `${node.width}px`,
                  height: `${node.height}px`
                }}
                data-testid="task-dag-node"
                data-task-id={node.id}
                data-layer={node.layer}
                title={node.title}
                aria-label={ariaLabel}
                aria-pressed={selected}
                onClick={() => selectNode(node.id)}
                onKeyDown={(event) => handleNodeKeyDown(event, node.id)}
              >
                <span className="ao-dag-node-head">
                  <span className={`ao-stream-chip is-${tone}`}>{statusLabel(node.status)}</span>
                  {node.inCycle ? <span className="ao-stream-chip is-warning">环</span> : null}
                  {node.missingDeps.length ? (
                    <span
                      className="ao-stream-chip is-danger"
                      title={`缺失依赖：${node.missingDeps.join('、')}`}
                    >
                      缺 {node.missingDeps.length} 依赖
                    </span>
                  ) : null}
                </span>
                <strong className="ao-dag-node-title">{node.title}</strong>
                {node.dispatchCount || node.winnerDispatchId ? (
                  <span className="ao-dag-node-meta">
                    {node.dispatchCount ? <span>{node.dispatchCount} 个 Worker</span> : null}
                    {node.winnerDispatchId ? (
                      <span className="ao-dag-winner" title={node.winnerDispatchId}>
                        已选定
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <ul
        className="ao-visually-hidden"
        aria-label="任务依赖文字清单"
        data-testid="task-dag-text-fallback"
      >
        {graph.nodes.map((node) => {
          const deps = node.deps.length
            ? node.deps
                .map((dep) => {
                  const parent = nodeById.get(dep);
                  return parent ? `${parent.title}（${dep}）` : `${dep}（缺失）`;
                })
                .join('、')
            : '无依赖';
          return (
            <li key={node.id}>
              {node.title}，状态 {statusLabel(node.status)}，依赖 {deps}
              {node.inCycle ? '，处于依赖环' : ''}
              {node.dispatchCount ? `，已派发 ${node.dispatchCount} 次` : ''}
              {node.winnerDispatchId ? `，获胜 dispatch ${node.winnerDispatchId}` : ''}
            </li>
          );
        })}
      </ul>

      {selectedNode ? (
        <section
          className="ao-task-dag-detail"
          data-testid="task-dag-detail"
          data-task-id={selectedNode.id}
          aria-live="polite"
          aria-label={`任务详情：${selectedNode.title}`}
        >
          <header className="ao-task-dag-detail-head">
            <strong>{selectedNode.title}</strong>
            <span className={`ao-stream-chip is-${taskStatusTone(selectedNode.status)}`}>
              {statusLabel(selectedNode.status)}
            </span>
            {selectedNode.inCycle ? (
              <span className="ao-stream-chip is-warning">依赖环</span>
            ) : null}
          </header>

          <dl className="ao-task-dag-detail-meta">
            <div>
              <dt>依赖</dt>
              <dd>
                {selectedNode.deps.length ? (
                  <ul className="ao-dag-deps">
                    {selectedNode.deps.map((dep) => {
                      const parent = nodeById.get(dep);
                      return (
                        <li key={dep}>
                          <code>{dep}</code>
                          <span>{parent ? parent.title : '缺失依赖'}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <span>无依赖</span>
                )}
              </dd>
            </div>
            {selectedNode.dispatchCount ? (
              <div>
                <dt>派发</dt>
                <dd>{selectedNode.dispatchCount} 个 Worker</dd>
              </div>
            ) : null}
            {selectedNode.winnerDispatchId ? (
              <div>
                <dt>获胜</dt>
                <dd>
                  <code>{selectedNode.winnerDispatchId}</code>
                </dd>
              </div>
            ) : null}
          </dl>

          {selectedSpec ? (
            <div className="ao-task-dag-detail-block">
              <span>规格</span>
              <div className="ao-task-dag-detail-copy">
                <MarkdownMessage text={selectedSpec} />
              </div>
            </div>
          ) : null}
          {selectedResult ? (
            <div className="ao-task-dag-detail-block">
              <span>结果</span>
              <div className="ao-task-dag-detail-copy">
                <MarkdownMessage text={selectedResult} />
              </div>
            </div>
          ) : null}
          {selectedNote ? (
            <div className="ao-task-dag-detail-block">
              <span>备注</span>
              <div className="ao-task-dag-detail-copy">
                <MarkdownMessage text={selectedNote} />
              </div>
            </div>
          ) : null}
          {selectedError ? (
            <div className="ao-task-dag-detail-block">
              <span>错误</span>
              <p className="ao-task-dag-detail-error" title={selectedError}>
                {excerpt(selectedError, 500)}
              </p>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function taskDagPropsEqual(previous: TaskDagProps, next: TaskDagProps): boolean {
  return (
    previous.selectedTaskId === next.selectedTaskId &&
    previous.onSelectTask === next.onSelectTask &&
    previous.totalTaskCount === next.totalTaskCount &&
    structurallyEqual(previous.tasks, next.tasks)
  );
}

export const TaskDag = memo(TaskDagComponent, taskDagPropsEqual);
