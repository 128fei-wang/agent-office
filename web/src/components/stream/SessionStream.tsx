import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type UIEvent as ReactUIEvent
} from 'react';
import type {
  CoordinatorEvent,
  Gate,
  Message,
  ProviderInfo,
  Task,
  Transcript,
  Worker
} from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import {
  coordinatorStatusLabel,
  excerpt,
  formatTime,
  permissionLabel,
  statusLabel
} from '../../utils/format';
import type { SessionStreamProps } from '../contracts';
import { GateCard } from '../gates/GateCard';
import { HistoryModal } from '../history/HistoryModal';
import { RetryDialog } from '../retry/RetryDialog';
import { ChildThreadPanel } from '../threads/ChildThreadPanel';
import { MarkdownMessage } from './MarkdownMessage';
import { structurallyEqual } from './memoCompare';
import { TaskDag } from './TaskDag';
import {
  buildStopProofEvidence,
  collectErrorDetails,
  failedStageLabel,
  readCircuitBrokenInfo,
  readResidualResources,
  redactSensitiveText,
  resolveFailedStage,
  stopReasonLabel,
  type EvidenceValue
} from './workerDetails';
import './stream.css';

const MAX_COORDINATOR_EVENTS = 80;
const MAX_WORKER_LOG_CHARS = 8000;
const ACTIVE_WORKER_STATUSES = new Set(['queued', 'starting', 'running', 'dispatched']);
const PRIORITY_WORKER_STATUSES = new Set([
  ...ACTIVE_WORKER_STATUSES,
  'waiting',
  'waiting_human',
  'waiting_approval',
  'blocked'
]);
const TASK_RETRY_BLOCKED_STATUSES = new Set(['done', 'dispatched', 'racing']);
const STREAM_BOTTOM_THRESHOLD_PX = 48;

export const MESSAGE_PAGE_SIZE = 40;
export const WORKER_PAGE_SIZE = 12;
export const GATE_WINDOW_THRESHOLD = 50;
export const GATE_RESOLVED_PAGE_SIZE = 20;
export const TASK_DISPLAY_LIMIT = 100;

const EMPTY_WORKERS: Worker[] = [];
const EMPTY_TASKS: Task[] = [];
const EMPTY_EVENTS: CoordinatorEvent[] = [];

type TaskView = 'list' | 'graph';

interface RetryTarget {
  dispatch: Worker;
  task?: Task;
  providers: ProviderInfo[];
}

interface StreamWorkspaceState {
  providers?: ProviderInfo[];
  refreshTranscript?: (force?: boolean) => Promise<void> | void;
  refreshAll?: () => Promise<void> | void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}

function canRetryWorker(worker: Worker, task?: Task): boolean {
  if (!worker.id) return false;
  const status = normalizeText(worker.status).toLowerCase();
  if (ACTIVE_WORKER_STATUSES.has(status)) return false;
  const taskStatus = normalizeText(task?.status).toLowerCase();
  if (taskStatus && TASK_RETRY_BLOCKED_STATUSES.has(taskStatus)) return false;
  return true;
}

function handoffHasOmission(handoff: Record<string, unknown>): boolean {
  if (
    handoff.truncated === true ||
    handoff.historyOmitted === true ||
    (Array.isArray(handoff.omittedItems) && handoff.omittedItems.length > 0)
  ) {
    return true;
  }
  const omitted = handoff.omitted;
  if (!isRecord(omitted)) return false;
  return omitted.truncated === true || Number(omitted.count) > 0;
}

function collectTranscriptHandoffs(transcript: Transcript): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  function append(value: unknown) {
    if (!isRecord(value)) return;
    const id = normalizeText(value.id);
    if (!id || seen.has(id)) return;
    seen.add(id);
    rows.push(value);
  }

  const topLevel = transcript.handoffs;
  if (Array.isArray(topLevel)) {
    for (const row of topLevel) append(row);
  }
  for (const worker of transcript.workers || []) {
    const inlineHandoff = worker.handoff;
    if (isRecord(inlineHandoff)) append(inlineHandoff);
    const handoffId = normalizeText(worker.handoffId);
    if (handoffId && !seen.has(handoffId)) {
      seen.add(handoffId);
      rows.push({
        id: handoffId,
        reason: normalizeText(worker.handoffReason)
      });
    }
  }
  return rows;
}

function transcriptHasOmittedHistory(
  transcript: Transcript,
  handoffs: Array<Record<string, unknown>>
): boolean {
  if (
    transcript.historyOmitted === true ||
    transcript.truncated === true ||
    (Array.isArray(transcript.omittedItems) && transcript.omittedItems.length > 0)
  ) {
    return true;
  }
  const run = transcript.run;
  if (
    run &&
    (run.historyOmitted === true ||
      run.truncated === true ||
      (Array.isArray(run.omittedItems) && run.omittedItems.length > 0))
  ) {
    return true;
  }
  return handoffs.some(handoffHasOmission);
}

function initialHistoryHandoffId(handoffs: Array<Record<string, unknown>>): string {
  for (let index = handoffs.length - 1; index >= 0; index -= 1) {
    if (handoffHasOmission(handoffs[index])) {
      return normalizeText(handoffs[index].id);
    }
  }
  for (let index = handoffs.length - 1; index >= 0; index -= 1) {
    const id = normalizeText(handoffs[index].id);
    if (id) return id;
  }
  return '';
}

function readWorkspaceState(): StreamWorkspaceState | undefined {
  try {
    return useWorkspaceStore.getState?.() as unknown as StreamWorkspaceState | undefined;
  } catch {
    return undefined;
  }
}

function refreshTranscriptAfterAction(): void {
  const state = readWorkspaceState();
  if (!state) return;
  try {
    const pending =
      typeof state.refreshTranscript === 'function'
        ? state.refreshTranscript(true)
        : typeof state.refreshAll === 'function'
          ? state.refreshAll()
          : undefined;
    if (pending && typeof pending.catch === 'function') {
      void pending.catch(() => undefined);
    }
  } catch {
    // A background refresh failure must not hide the completed retry response.
  }
}

interface MessageRoleMeta {
  key: string;
  label: string;
  tone: 'accent' | 'purple' | 'warning' | 'success' | 'danger' | 'muted';
}

const MESSAGE_ROLE_META: Record<string, MessageRoleMeta> = {
  user: { key: 'user', label: '用户', tone: 'accent' },
  coordinator: { key: 'coordinator', label: '协调者', tone: 'purple' },
  system: { key: 'system', label: '系统', tone: 'muted' },
  note: { key: 'note', label: '备注', tone: 'warning' },
  question: { key: 'question', label: '提问', tone: 'warning' },
  answer: { key: 'answer', label: '答复', tone: 'success' },
  approval: { key: 'approval', label: '审批', tone: 'accent' },
  completion: { key: 'completion', label: '完成', tone: 'success' },
  failure: { key: 'failure', label: '失败', tone: 'danger' },
  worker_done: { key: 'worker_done', label: 'Worker 完成', tone: 'success' },
  worker: { key: 'worker', label: 'Worker', tone: 'muted' },
  assistant: { key: 'assistant', label: '助手', tone: 'purple' },
  tool: { key: 'tool', label: '工具', tone: 'accent' }
};

interface WorkerWaitInfo {
  label: '等待回答' | '等待审批';
  reason: string;
  approval: boolean;
}

function parseTime(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveMessageRole(message: Message): MessageRoleMeta {
  const candidates = [message.type, message.role]
    .map((value) =>
      String(value || '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean);
  for (const candidate of candidates) {
    const known = MESSAGE_ROLE_META[candidate];
    if (known) return known;
  }
  const raw = candidates[0] || '';
  if (/fail|error|失败/.test(raw)) return MESSAGE_ROLE_META.failure;
  if (/done|complete|完成/.test(raw)) return MESSAGE_ROLE_META.completion;
  return { key: 'message', label: raw || '消息', tone: 'muted' };
}

function mergeWorkers(workers: Worker[] | undefined, dispatches: Worker[] | undefined): Worker[] {
  const dispatchesById = new Map<string, Worker>();
  for (const dispatch of dispatches || []) {
    if (dispatch?.id) dispatchesById.set(dispatch.id, dispatch);
  }

  const workerById = new Map<string, Worker>();
  const orderedIds: string[] = [];
  for (const worker of workers || []) {
    if (!worker?.id) continue;
    if (!workerById.has(worker.id)) orderedIds.push(worker.id);
    const base = dispatchesById.get(worker.id);
    workerById.set(worker.id, base ? { ...base, ...worker } : worker);
  }
  for (const dispatch of dispatches || []) {
    if (!dispatch?.id || workerById.has(dispatch.id)) continue;
    orderedIds.push(dispatch.id);
    workerById.set(dispatch.id, dispatch);
  }
  return orderedIds.map((id) => workerById.get(id)).filter((row): row is Worker => Boolean(row));
}

function resolveWaitInfo(worker: Worker, gates: Gate[]): WorkerWaitInfo | null {
  const observation = worker.observation;
  const openGate = gates.find(
    (gate) =>
      gate.status !== 'resolved' &&
      ((observation?.gateId && gate.id === observation.gateId) ||
        (!observation?.gateId && gate.dispatchId === worker.id))
  );
  if (!observation?.waitingOnHuman && !openGate) return null;

  const explicitKind = String(observation?.kind || openGate?.kind || '').toLowerCase();
  const approval = explicitKind
    ? /approval|permission|push|审批|推送|权限/.test(explicitKind)
    : /approval|permission|push|审批|推送|权限/.test(String(observation?.reason || ''));
  const reason = String(
    observation?.reason ||
      openGate?.question ||
      (approval ? 'Worker 正在等待人工审批。' : 'Worker 正在等待你的回答。')
  ).trim();
  return {
    label: approval ? '等待审批' : '等待回答',
    reason: reason || 'Worker 正在等待人工处理。',
    approval
  };
}

function truncateWorkerLog(log?: string): { text: string; truncated: boolean } {
  const value = String(log || '').trim();
  if (!value) return { text: '', truncated: false };
  if (value.length <= MAX_WORKER_LOG_CHARS) return { text: value, truncated: false };
  return {
    text: value.slice(-MAX_WORKER_LOG_CHARS),
    truncated: true
  };
}

function isPriorityWorker(worker: Worker, waitInfo: WorkerWaitInfo | null): boolean {
  const status = String(worker.status || '')
    .trim()
    .toLowerCase();
  return PRIORITY_WORKER_STATUSES.has(status) || Boolean(waitInfo);
}

// 活动/等待人类与已打开子线程/重试目标优先保留，再用最新 Worker 填满页容量。
function selectVisibleWorkers(
  workers: Worker[],
  priorityIds: ReadonlySet<string>,
  pinnedIds: ReadonlySet<string>,
  capacity: number
): Worker[] {
  if (workers.length <= WORKER_PAGE_SIZE) return workers;
  const selected = new Set<string>();
  for (const worker of workers) {
    if (priorityIds.has(worker.id) || pinnedIds.has(worker.id)) selected.add(worker.id);
  }
  for (let index = workers.length - 1; index >= 0 && selected.size < capacity; index -= 1) {
    selected.add(workers[index].id);
  }
  return workers.filter((worker) => selected.has(worker.id));
}

const EventList = memo(
  function EventList({ events }: { events: CoordinatorEvent[] }) {
    return (
      <div className="ao-event-list">
        {events.map((event, index) => {
          const key = event.id || `event-${index}`;
          if (event.kind === 'tool') {
            const command = String(event.command || '');
            const status = String(event.status || '');
            return (
              <details key={key} className="ao-event-tool" data-event-kind="tool">
                <summary className="ao-event-summary">
                  <span className="ao-stream-chip is-accent">工具</span>
                  <strong className="ao-event-name">{event.name || 'Tool'}</strong>
                  {command ? (
                    <span className="ao-event-command-preview" title={command}>
                      {excerpt(command, 96)}
                    </span>
                  ) : null}
                  {status ? <span className="ao-event-status">{statusLabel(status)}</span> : null}
                  {event.duration ? (
                    <span className="ao-event-duration">耗时 {event.duration}</span>
                  ) : null}
                </summary>
                <div className="ao-event-body">
                  <pre className="ao-event-output">{event.output || '（无工具输出）'}</pre>
                </div>
              </details>
            );
          }

          if (event.kind === 'meta') {
            const lines = Array.isArray(event.lines)
              ? event.lines.map((line) => String(line)).filter(Boolean)
              : [];
            const metaText = lines.length ? lines.join('\n') : String(event.text || '');
            if (!metaText) return null;
            return (
              <div key={key} className="ao-event-meta" data-event-kind="meta">
                {metaText}
              </div>
            );
          }

          const body = String(event.text || '');
          if (!body) return null;
          return (
            <div key={key} className="ao-event-text" data-event-kind="text">
              <MarkdownMessage text={body} />
            </div>
          );
        })}
      </div>
    );
  },
  (previous, next) => structurallyEqual(previous.events, next.events)
);

interface TaskCardProps {
  task: Task;
}

const TaskCard = memo(
  function TaskCard({ task }: TaskCardProps) {
    const spec = String(task.spec || '').trim();
    const specLong = spec.length > 160 || spec.split(/\r?\n/).length > 3;
    const deps = Array.isArray(task.deps)
      ? task.deps.map((dep) => String(dep || '').trim()).filter(Boolean)
      : [];
    const result = String(task.result || '').trim();
    const note = String(task.note || '').trim();
    const title = String(task.title || task.id || '未命名任务');
    const status = String(task.status || 'pending');

    return (
      <article
        className={`ao-task-card ${task.gateOpen ? 'is-gate-open' : ''}`}
        data-testid="task-card"
        data-task-id={task.id}
      >
        <header className="ao-task-head">
          <h3>{title}</h3>
          <span className={`ao-task-status is-${status}`}>{statusLabel(status)}</span>
          {task.gateOpen ? <span className="ao-stream-chip is-warning">待处理 Gate</span> : null}
        </header>

        {spec ? (
          <div className="ao-task-spec-wrap">
            {specLong ? (
              <>
                <p className="ao-task-spec">{excerpt(spec, 160)}</p>
                <details className="ao-task-spec-details">
                  <summary>查看完整规格</summary>
                  <MarkdownMessage text={spec} className="ao-task-spec-full" />
                </details>
              </>
            ) : (
              <MarkdownMessage text={spec} className="ao-task-spec" />
            )}
          </div>
        ) : null}

        {deps.length ? (
          <p className="ao-task-meta">
            依赖 <code>{deps.join(' · ')}</code>
          </p>
        ) : null}

        {result ? (
          <div className="ao-task-result">
            <span>结果</span>
            <MarkdownMessage text={result} className="ao-task-result-markdown" />
          </div>
        ) : null}

        {note ? (
          <div className="ao-task-result">
            <span>备注</span>
            <MarkdownMessage text={note} className="ao-task-result-markdown" />
          </div>
        ) : null}
      </article>
    );
  },
  (previous, next) => structurallyEqual(previous.task, next.task)
);

function EvidenceValueText({ entry }: { entry: EvidenceValue }) {
  if (!entry.truncated) return <code>{entry.value}</code>;
  return (
    <details className="ao-evidence-value" data-evidence-key={entry.key}>
      <summary title={entry.fullValue}>{entry.value}</summary>
      <pre>{entry.fullValue}</pre>
    </details>
  );
}

function WorkerEvidenceList({ entries }: { entries: EvidenceValue[] }) {
  return (
    <dl className="ao-worker-evidence-list">
      {entries.map((entry) => (
        <div key={entry.key}>
          <dt>{entry.label}</dt>
          <dd>
            <EvidenceValueText entry={entry} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function WorkerErrorAlert({ value }: { value: unknown }) {
  const raw = redactSensitiveText(value).trim();
  if (!raw) return null;
  const long = raw.length > 360 || raw.split(/\r?\n/).length > 5;
  return (
    <div className="ao-worker-error-wrap">
      <p className="ao-worker-error" role="alert" data-testid="worker-error">
        {long ? `${raw.slice(0, 360)}…` : raw}
      </p>
      {long ? (
        <details className="ao-worker-error-more" data-testid="worker-error-full">
          <summary>查看完整错误</summary>
          <pre>{raw}</pre>
        </details>
      ) : null}
    </div>
  );
}

interface WorkerCardProps {
  worker: Worker;
  task?: Task;
  childWorkers: Worker[];
  waitInfo: WorkerWaitInfo | null;
  workers: Worker[];
  transcript: Transcript;
  threadOpen: boolean;
  onToggleThread: (workerId: string) => void;
  onCloseThread: () => void;
  onRequestRetry: (worker: Worker, task: Task | undefined, trigger: HTMLButtonElement) => void;
}

const WorkerCard = memo(function WorkerCard({
  worker,
  task,
  childWorkers,
  waitInfo,
  workers,
  transcript,
  threadOpen,
  onToggleThread,
  onCloseThread,
  onRequestRetry
}: WorkerCardProps) {
  const parentId = String(worker.parentDispatchId || '').trim();
  const depth = Math.max(0, Number(worker.depth) || 0);
  const isChild = Boolean(parentId) || depth > 0;
  const events = Array.isArray(worker.events) ? worker.events : [];
  const log = truncateWorkerLog(worker.log);
  const summary = String(worker.summary || worker.workerSummary || '').trim();
  const branch = String(worker.branch || '').trim();
  const worktree = String(worker.worktree || '').trim();
  const diffStat = String(worker.diffStat || '')
    .replace(/\s+/g, ' ')
    .trim();
  const testsSummary = String(worker.tests || '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-1)[0];
  const providerId = String(worker.providerId || '').trim();
  const model = String(worker.model || '').trim();
  const effort = String(worker.effort || '').trim();
  const permissionMode = String(worker.permissionMode || '').trim();
  const status = String(worker.status || 'unknown');
  const statusKey = status.toLowerCase();
  const isStopped = statusKey === 'stopped';
  const failedStageRaw = resolveFailedStage(worker);
  const workerErrorText = redactSensitiveText(worker.error).trim();
  const errorDetails = collectErrorDetails(worker.errorDetails).filter((entry) => {
    if (entry.key === 'failedStage') return false;
    if (entry.key === 'error' && workerErrorText) return false;
    return true;
  });
  const errorDetailsPreview = errorDetails
    .slice(0, 2)
    .map((entry) => `${entry.label} ${excerpt(entry.value, 48)}`)
    .join(' · ');
  const stopProof = buildStopProofEvidence(worker.stopProof, worker.stopReason);
  const stopReason = normalizeText(worker.stopReason);
  const cascadeIncomplete = worker.cascadeIncomplete === true;
  const hasCascadeInfo = Boolean(
    worker.cascadeStopped || worker.stoppedByDispatchId || cascadeIncomplete
  );
  const circuit = readCircuitBrokenInfo(worker, task);
  const residualResources = readResidualResources(worker.residualResources);
  const isFailed =
    !isStopped && (statusKey === 'failed' || Boolean(workerErrorText) || Boolean(failedStageRaw));
  const retryable = canRetryWorker(worker, task);

  return (
    <Fragment>
      <article
        id={`worker-${worker.id}`}
        className={`ao-worker-card ${waitInfo ? 'is-waiting' : ''} ${
          isFailed ? 'is-failed' : ''
        } ${isStopped ? 'is-stopped' : ''} ${worker.cascadeStopped ? 'is-cascade-stopped' : ''}`}
        data-testid="worker-card"
        data-worker-id={worker.id}
      >
        <header className="ao-worker-head">
          <div className="ao-worker-title">
            <span className={`ao-worker-status is-${status}`}>{statusLabel(status)}</span>
            <h3>{worker.agentName || 'Worker'}</h3>
            {task?.title ? <span className="ao-worker-task-title">{task.title}</span> : null}
          </div>
          <code className="ao-worker-id">{worker.id}</code>
        </header>

        {isChild ? (
          <div className="ao-worker-lineage" data-testid="worker-lineage">
            <span className="ao-stream-chip is-accent">子 Worker</span>
            <span>
              父级 <code>{parentId || '—'}</code>
            </span>
            <span>depth {depth}</span>
          </div>
        ) : null}

        {waitInfo ? (
          <div
            className={`ao-worker-wait ${waitInfo.approval ? 'is-approval' : 'is-question'}`}
            role="status"
            data-testid="worker-waiting"
          >
            <strong>{waitInfo.label}</strong>
            <p>{waitInfo.reason}</p>
          </div>
        ) : null}

        {branch || worktree || diffStat || testsSummary ? (
          <dl className="ao-worker-context">
            {branch ? (
              <div>
                <dt>分支</dt>
                <dd title={branch}>
                  <code>{branch}</code>
                </dd>
              </div>
            ) : null}
            {worktree ? (
              <div>
                <dt>Worktree</dt>
                <dd title={worktree}>
                  <code>{worktree}</code>
                </dd>
              </div>
            ) : null}
            {diffStat ? (
              <div>
                <dt>变更</dt>
                <dd title={worker.diffStat}>
                  <code>{diffStat}</code>
                </dd>
              </div>
            ) : null}
            {testsSummary ? (
              <div>
                <dt>测试</dt>
                <dd title={worker.tests}>
                  <code>{testsSummary}</code>
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {providerId || model || effort || permissionMode || (Number(worker.attempt) || 0) > 1 ? (
          <div className="ao-worker-badges">
            {providerId ? <span className="ao-stream-chip">服务 {providerId}</span> : null}
            {model ? <span className="ao-stream-chip">模型 {model}</span> : null}
            {effort ? <span className="ao-stream-chip">推理 {effort}</span> : null}
            {permissionMode ? (
              <span
                className={`ao-stream-chip ${permissionMode === 'full' ? 'is-danger' : 'is-muted'}`}
              >
                权限 {permissionLabel(permissionMode)}
              </span>
            ) : null}
            {(Number(worker.attempt) || 0) > 1 ? (
              <span className="ao-stream-chip">第 {Number(worker.attempt)} 次尝试</span>
            ) : null}
          </div>
        ) : null}

        {failedStageRaw || errorDetails.length || workerErrorText ? (
          <div className="ao-worker-failure" data-testid="worker-failure">
            {failedStageRaw ? (
              <div className="ao-worker-failure-head">
                <span
                  className="ao-stream-chip is-danger"
                  data-testid="worker-failed-stage"
                  title={failedStageRaw}
                >
                  失败阶段：{failedStageLabel(failedStageRaw)}
                </span>
              </div>
            ) : null}
            <WorkerErrorAlert value={worker.error} />
            {errorDetails.length ? (
              <details className="ao-worker-evidence" data-testid="worker-error-details">
                <summary>
                  错误详情
                  {errorDetailsPreview
                    ? ` · ${errorDetailsPreview}`
                    : ` · ${errorDetails.length} 项`}
                </summary>
                <WorkerEvidenceList entries={errorDetails} />
              </details>
            ) : null}
          </div>
        ) : null}

        {summary ? <MarkdownMessage text={summary} className="ao-worker-summary" /> : null}

        {stopProof.present ? (
          <section
            className={`ao-worker-proof${
              stopProof.confirmed === false
                ? ' is-unconfirmed'
                : stopProof.confirmed === true
                  ? ' is-confirmed'
                  : ''
            }`}
            data-testid="worker-stop-proof"
            data-confirmed={stopProof.confirmed === null ? undefined : String(stopProof.confirmed)}
            aria-label="停止证明"
          >
            <div className="ao-worker-proof-summary">
              <strong>{stopProof.headline}</strong>
              <span>{stopProof.summary}</span>
            </div>
            <details className="ao-worker-evidence">
              <summary>查看停止证明详情</summary>
              <WorkerEvidenceList entries={stopProof.entries} />
            </details>
          </section>
        ) : null}

        {hasCascadeInfo ? (
          <details
            className={`ao-worker-cascade${cascadeIncomplete ? ' is-incomplete' : ''}`}
            data-testid="worker-cascade"
          >
            <summary>
              <strong>{worker.cascadeStopped ? '随父级停止' : '已停止'}</strong>
              {cascadeIncomplete ? (
                <span className="ao-stream-chip is-danger">部分子线程未确认</span>
              ) : null}
              {worker.stoppedByDispatchId ? (
                <span>
                  {' '}
                  · 来源 <code>{worker.stoppedByDispatchId}</code>
                </span>
              ) : null}
            </summary>
            <dl className="ao-worker-evidence-list">
              {worker.cascadeStopped ? (
                <div>
                  <dt>级联停止</dt>
                  <dd>
                    <code>是</code>
                  </dd>
                </div>
              ) : null}
              {stopReason ? (
                <div>
                  <dt>停止原因</dt>
                  <dd>
                    <code>
                      {stopReasonLabel(stopReason)} · {stopReason}
                    </code>
                  </dd>
                </div>
              ) : null}
              {worker.stoppedByDispatchId ? (
                <div>
                  <dt>停止来源</dt>
                  <dd>
                    <code>{worker.stoppedByDispatchId}</code>
                  </dd>
                </div>
              ) : null}
              {cascadeIncomplete ? (
                <div>
                  <dt>级联完整性</dt>
                  <dd>
                    <code>部分子线程停止未确认</code>
                  </dd>
                </div>
              ) : null}
            </dl>
          </details>
        ) : null}

        {circuit.broken ? (
          <details className="ao-worker-circuit" data-testid="worker-circuit-broken">
            <summary>
              <strong>重试熔断</strong> · 连续启动失败，后续重试已阻止
            </summary>
            <dl className="ao-worker-evidence-list">
              <div>
                <dt>熔断状态</dt>
                <dd>
                  <code>已触发</code>
                </dd>
              </div>
              {circuit.startFailures ? (
                <div>
                  <dt>连续失败</dt>
                  <dd>
                    <code>{circuit.startFailures} 次</code>
                  </dd>
                </div>
              ) : null}
              {circuit.attempt ? (
                <div>
                  <dt>尝试次数</dt>
                  <dd>
                    <code>{circuit.attempt}</code>
                  </dd>
                </div>
              ) : null}
              {circuit.retryPolicy ? (
                <div>
                  <dt>重试策略</dt>
                  <dd>
                    <code>{circuit.retryPolicy}</code>
                  </dd>
                </div>
              ) : null}
              {circuit.retryable ? (
                <div>
                  <dt>可重试</dt>
                  <dd>
                    <code>{circuit.retryable}</code>
                  </dd>
                </div>
              ) : null}
              {circuit.automaticRetry ? (
                <div>
                  <dt>自动重试</dt>
                  <dd>
                    <code>{circuit.automaticRetry}</code>
                  </dd>
                </div>
              ) : null}
            </dl>
          </details>
        ) : null}

        {residualResources.total ? (
          <section
            className="ao-worker-residual"
            data-testid="worker-residual-resources"
            aria-label="残留资源"
          >
            <div className="ao-worker-residual-head">
              <strong>残留资源</strong>
              <span>{residualResources.total} 项</span>
            </div>
            <ul className="ao-worker-residual-list">
              {residualResources.entries.slice(0, 2).map((entry) => (
                <li key={entry.id} title={entry.fullValue}>
                  <code>{entry.value}</code>
                </li>
              ))}
            </ul>
            {residualResources.total > 2 ||
            residualResources.entries.some((entry) => entry.truncated) ? (
              <details className="ao-worker-residual-more" data-testid="worker-residual-details">
                <summary>查看完整残留信息</summary>
                <ul className="ao-worker-residual-list">
                  {residualResources.entries.map((entry) => (
                    <li key={`all-${entry.id}`} title={entry.fullValue}>
                      <code>{entry.fullValue}</code>
                    </li>
                  ))}
                </ul>
                {residualResources.total > residualResources.entries.length ? (
                  <p className="ao-worker-log-note">
                    另有 {residualResources.total - residualResources.entries.length} 项未展开。
                  </p>
                ) : null}
              </details>
            ) : null}
          </section>
        ) : null}

        {childWorkers.length ? (
          <div className="ao-worker-helpers">
            <span className="ao-worker-helpers-title">子线程 {childWorkers.length}</span>
            <ul>
              {childWorkers.map((child) => (
                <li key={child.id}>
                  <span>{child.agentName || 'Worker'}</span>
                  <code>{child.id}</code>
                  <span>{statusLabel(child.status)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {events.length ? (
          <EventList events={events} />
        ) : log.text ? (
          <details className="ao-worker-log" data-testid="worker-log">
            <summary>
              运行日志
              {log.truncated ? `（仅末尾 ${MAX_WORKER_LOG_CHARS} 字符）` : ''}
            </summary>
            {log.truncated ? (
              <p className="ao-worker-log-note">日志过长，已省略较早内容。</p>
            ) : null}
            <pre>{log.text}</pre>
          </details>
        ) : (
          <p className="ao-worker-empty">
            {status === 'running' || status === 'starting' || status === 'queued'
              ? '正在等待 Worker 输出…'
              : '这个 Worker 暂无事件输出。'}
          </p>
        )}

        {retryable || isChild ? (
          <div className="ao-worker-actions">
            {retryable ? (
              <button
                type="button"
                className="ao-worker-retry-button"
                data-testid="retry-dispatch-button"
                aria-label={`重试或更换模型：${worker.agentName || 'Worker'}（${worker.id}）`}
                title="创建 Portable Handoff 后重试，可指定 Provider、模型与 Effort"
                onClick={(event) => onRequestRetry(worker, task, event.currentTarget)}
              >
                重试 / 换模型…
              </button>
            ) : null}
            {isChild ? (
              <button
                type="button"
                className="ao-worker-thread-button"
                aria-expanded={threadOpen}
                aria-controls={`thread-panel-${worker.id}`}
                onClick={() => onToggleThread(worker.id)}
              >
                {threadOpen ? '收起子线程' : '查看子线程'}
              </button>
            ) : null}
          </div>
        ) : null}
      </article>

      {isChild && threadOpen ? (
        <ChildThreadPanel
          id={`thread-panel-${worker.id}`}
          worker={worker}
          workers={workers}
          transcript={transcript}
          onClose={onCloseThread}
        />
      ) : null}
    </Fragment>
  );
}, workerCardPropsEqual);

function childWorkerSummariesEqual(previous: Worker[], next: Worker[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    const left = previous[index];
    const right = next[index];
    if (
      left.id !== right.id ||
      left.agentName !== right.agentName ||
      left.status !== right.status
    ) {
      return false;
    }
  }
  return true;
}

function workerCardPropsEqual(previous: WorkerCardProps, next: WorkerCardProps): boolean {
  if (
    previous.threadOpen !== next.threadOpen ||
    previous.onToggleThread !== next.onToggleThread ||
    previous.onCloseThread !== next.onCloseThread ||
    previous.onRequestRetry !== next.onRequestRetry
  ) {
    return false;
  }
  if (!structurallyEqual(previous.waitInfo, next.waitInfo)) return false;
  if (!structurallyEqual(previous.worker, next.worker)) return false;
  if (!structurallyEqual(previous.task, next.task)) return false;
  if (!childWorkerSummariesEqual(previous.childWorkers, next.childWorkers)) return false;
  if (
    previous.threadOpen &&
    (previous.workers !== next.workers || previous.transcript !== next.transcript)
  ) {
    return false;
  }
  return true;
}

const MessageCard = memo(
  function MessageCard({ message }: { message: Message }) {
    const role = resolveMessageRole(message);
    const subject = String(message.subject || '').trim();
    const body = String(message.body ?? message.text ?? '');
    const createdAt = String(message.createdAt || '');
    return (
      <article
        className={`ao-message is-${role.key}`}
        data-testid="stream-message"
        data-message-type={role.key}
      >
        <header className="ao-message-head">
          <span className={`ao-stream-chip is-${role.tone}`}>{role.label}</span>
          {subject ? <strong className="ao-message-subject">{subject}</strong> : null}
          {createdAt ? (
            <time className="ao-message-time" dateTime={createdAt}>
              {formatTime(createdAt)}
            </time>
          ) : null}
        </header>
        {body ? (
          <MarkdownMessage text={body} className="ao-message-body" />
        ) : (
          <p className="ao-message-empty">（无正文）</p>
        )}
      </article>
    );
  },
  (previous, next) => structurallyEqual(previous.message, next.message)
);

const MemoGateCard = memo(
  GateCard,
  (previous, next) =>
    previous.onResolve === next.onResolve &&
    previous.busy === next.busy &&
    previous.error === next.error &&
    structurallyEqual(previous.gate, next.gate)
);

export function SessionStream(props: SessionStreamProps) {
  const { transcript, loading, error, onRetry, onResolveGate } = props;
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [retryTarget, setRetryTarget] = useState<RetryTarget | null>(null);
  const [retryNotice, setRetryNotice] = useState('');
  const [taskView, setTaskView] = useState<TaskView>('list');
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [messageWindowCount, setMessageWindowCount] = useState<number | null>(null);
  const [workerPageCount, setWorkerPageCount] = useState(1);
  const [gateResolvedPage, setGateResolvedPage] = useState(1);
  const [pinnedWorkerIds, setPinnedWorkerIds] = useState<string[]>([]);
  const taskListTabRef = useRef<HTMLButtonElement | null>(null);
  const taskGraphTabRef = useRef<HTMLButtonElement | null>(null);
  const historyReturnFocusRef = useRef<HTMLElement | null>(null);
  const retryReturnFocusRef = useRef<HTMLElement | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  const wasAtBottomRef = useRef(true);
  const messageWindowRef = useRef<number | null>(null);
  const messageScrollAnchorRef = useRef<{ top: number; height: number } | null>(null);
  const previousMessageStateRef = useRef<{ runId: string; total: number } | null>(null);
  const runIdentity = normalizeText(transcript?.run?.id);
  const runIdentityRef = useRef(runIdentity);

  const pinWorker = useCallback((workerId: string) => {
    if (!workerId) return;
    setPinnedWorkerIds((current) =>
      current.includes(workerId) ? current : [...current, workerId]
    );
  }, []);

  const handleToggleThread = useCallback(
    (workerId: string) => {
      pinWorker(workerId);
      setOpenThreadId((current) => (current === workerId ? null : workerId));
    },
    [pinWorker]
  );

  const handleCloseThread = useCallback(() => setOpenThreadId(null), []);

  const openRetryDialog = useCallback(
    (worker: Worker, task: Task | undefined, trigger: HTMLButtonElement) => {
      retryReturnFocusRef.current = trigger;
      pinWorker(worker.id);
      const state = readWorkspaceState();
      const providers = Array.isArray(state?.providers) ? state.providers : [];
      setRetryNotice('');
      setRetryTarget({ dispatch: worker, task, providers });
    },
    [pinWorker]
  );

  const transcriptWorkers = transcript?.workers;
  const transcriptDispatches = transcript?.dispatches;
  const workers = useMemo(
    () =>
      transcriptWorkers || transcriptDispatches
        ? mergeWorkers(transcriptWorkers, transcriptDispatches)
        : EMPTY_WORKERS,
    [transcriptWorkers, transcriptDispatches]
  );
  const tasks = useMemo(
    () => (Array.isArray(transcript?.tasks) ? transcript.tasks : EMPTY_TASKS),
    [transcript?.tasks]
  );
  const handoffs = useMemo(
    () => (transcript ? collectTranscriptHandoffs(transcript) : []),
    [transcript]
  );
  const hasOmittedHistory = useMemo(
    () => (transcript ? transcriptHasOmittedHistory(transcript, handoffs) : false),
    [transcript, handoffs]
  );
  const preferredHandoffId = useMemo(() => initialHistoryHandoffId(handoffs), [handoffs]);
  const taskById = useMemo(() => {
    const map = new Map<string, Task>();
    for (const task of tasks) {
      if (task?.id) map.set(task.id, task);
    }
    return map;
  }, [tasks]);

  useEffect(() => {
    if (runIdentityRef.current === runIdentity) return;
    runIdentityRef.current = runIdentity;
    setOpenThreadId(null);
    setHistoryOpen(false);
    setRetryTarget(null);
    setRetryNotice('');
    setTaskView('list');
    setSelectedTaskId('');
    setPinnedWorkerIds([]);
    setMessageWindowCount(null);
    setWorkerPageCount(1);
    setGateResolvedPage(1);
    messageScrollAnchorRef.current = null;
  }, [runIdentity]);

  useEffect(() => {
    if (selectedTaskId && !taskById.has(selectedTaskId)) setSelectedTaskId('');
  }, [selectedTaskId, taskById]);

  const sortedGates = useMemo(() => {
    return (transcript?.gates || [])
      .map((gate, index) => ({
        gate,
        index,
        open: gate.status !== 'resolved',
        time: parseTime(gate.createdAt)
      }))
      .sort((a, b) => {
        if (a.open !== b.open) return a.open ? -1 : 1;
        if (a.time !== b.time) return a.time - b.time;
        return a.index - b.index;
      })
      .map((row) => row.gate);
  }, [transcript?.gates]);

  const openGates = useMemo(
    () => sortedGates.filter((gate) => gate.status !== 'resolved'),
    [sortedGates]
  );
  const resolvedGates = useMemo(
    () => sortedGates.filter((gate) => gate.status === 'resolved'),
    [sortedGates]
  );
  const gateWindowActive = sortedGates.length > GATE_WINDOW_THRESHOLD;
  const visibleResolvedCount = gateWindowActive
    ? Math.min(resolvedGates.length, Math.max(1, gateResolvedPage) * GATE_RESOLVED_PAGE_SIZE)
    : resolvedGates.length;
  const visibleResolvedGates =
    resolvedGates.length > visibleResolvedCount
      ? resolvedGates.slice(resolvedGates.length - visibleResolvedCount)
      : resolvedGates;
  const visibleGates = gateWindowActive ? [...openGates, ...visibleResolvedGates] : sortedGates;
  const hiddenResolvedCount = resolvedGates.length - visibleResolvedGates.length;
  const openGateCount = openGates.length;

  const sortedMessages = useMemo(() => {
    return (transcript?.messages || [])
      .map((message, index) => ({
        message,
        index,
        time: parseTime(message.createdAt)
      }))
      .sort((a, b) => {
        if (a.time !== b.time) return a.time - b.time;
        return a.index - b.index;
      })
      .map((row) => row.message);
  }, [transcript?.messages]);

  const messageWindowActive = sortedMessages.length > MESSAGE_PAGE_SIZE;
  const requestedMessageCount = messageWindowActive
    ? Math.max(MESSAGE_PAGE_SIZE, messageWindowCount ?? MESSAGE_PAGE_SIZE)
    : sortedMessages.length;
  const effectiveMessageCount = Math.min(sortedMessages.length, requestedMessageCount);
  const visibleMessageStart = Math.max(0, sortedMessages.length - effectiveMessageCount);
  const visibleMessages = sortedMessages.slice(visibleMessageStart);
  const hiddenMessageCount = sortedMessages.length - visibleMessages.length;
  messageWindowRef.current = messageWindowCount;

  const waitInfoById = useMemo(() => {
    const map = new Map<string, WorkerWaitInfo | null>();
    for (const worker of workers) {
      map.set(worker.id, resolveWaitInfo(worker, sortedGates));
    }
    return map;
  }, [workers, sortedGates]);

  const priorityWorkerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const worker of workers) {
      if (isPriorityWorker(worker, waitInfoById.get(worker.id) ?? null)) ids.add(worker.id);
    }
    return ids;
  }, [workers, waitInfoById]);

  const pinnedWorkerSet = useMemo(() => {
    const ids = new Set(pinnedWorkerIds);
    if (openThreadId) ids.add(openThreadId);
    if (retryTarget?.dispatch.id) ids.add(retryTarget.dispatch.id);
    return ids;
  }, [pinnedWorkerIds, openThreadId, retryTarget]);

  const visibleWorkers = useMemo(
    () =>
      selectVisibleWorkers(
        workers,
        priorityWorkerIds,
        pinnedWorkerSet,
        workerPageCount * WORKER_PAGE_SIZE
      ),
    [workers, priorityWorkerIds, pinnedWorkerSet, workerPageCount]
  );
  const nextVisibleWorkers = useMemo(
    () =>
      selectVisibleWorkers(
        workers,
        priorityWorkerIds,
        pinnedWorkerSet,
        (workerPageCount + 1) * WORKER_PAGE_SIZE
      ),
    [workers, priorityWorkerIds, pinnedWorkerSet, workerPageCount]
  );
  const moreWorkerCount = Math.max(0, nextVisibleWorkers.length - visibleWorkers.length);
  const hiddenWorkerCount = workers.length - visibleWorkers.length;
  const workerWindowActive = workers.length > WORKER_PAGE_SIZE;

  const childrenByParentId = useMemo(() => {
    const map = new Map<string, Worker[]>();
    for (const worker of workers) {
      const parentId = String(worker.parentDispatchId || '');
      if (!parentId) continue;
      const existing = map.get(parentId);
      if (existing) existing.push(worker);
      else map.set(parentId, [worker]);
    }
    return map;
  }, [workers]);

  const visibleTasks = useMemo(
    () => (tasks.length > TASK_DISPLAY_LIMIT ? tasks.slice(0, TASK_DISPLAY_LIMIT) : tasks),
    [tasks]
  );
  const taskWindowActive = tasks.length > TASK_DISPLAY_LIMIT;

  useLayoutEffect(() => {
    const currentTotal = sortedMessages.length;
    const previous = previousMessageStateRef.current;
    previousMessageStateRef.current = { runId: runIdentity, total: currentTotal };
    if (!previous || previous.runId !== runIdentity) return;

    if (currentTotal > previous.total) {
      const delta = currentTotal - previous.total;
      // 用户已展开历史后，新消息只扩展已挂载数量，避免丢失已加载内容。
      if (messageWindowRef.current !== null && messageWindowRef.current > MESSAGE_PAGE_SIZE) {
        setMessageWindowCount((current) =>
          current === null ? null : Math.min(currentTotal, current + delta)
        );
      }
      if (wasAtBottomRef.current && streamRef.current) {
        streamRef.current.scrollTop = streamRef.current.scrollHeight;
      }
      return;
    }

    if (currentTotal < previous.total && messageWindowRef.current !== null) {
      setMessageWindowCount((current) => {
        if (current === null || current <= currentTotal) return current;
        return currentTotal > MESSAGE_PAGE_SIZE ? currentTotal : null;
      });
    }
  }, [runIdentity, sortedMessages.length]);

  useLayoutEffect(() => {
    const anchor = messageScrollAnchorRef.current;
    const scroller = streamRef.current;
    if (!anchor || !scroller) return;
    messageScrollAnchorRef.current = null;
    const delta = scroller.scrollHeight - anchor.height;
    if (delta > 0) scroller.scrollTop = anchor.top + delta;
    wasAtBottomRef.current = false;
  }, [visibleMessageStart]);

  const coordinatorEvents = Array.isArray(transcript?.coordinatorEvents)
    ? transcript.coordinatorEvents
    : EMPTY_EVENTS;
  const coordinatorOmitted = Math.max(0, coordinatorEvents.length - MAX_COORDINATOR_EVENTS);
  const visibleCoordinatorEvents = coordinatorOmitted
    ? coordinatorEvents.slice(-MAX_COORDINATOR_EVENTS)
    : coordinatorEvents;
  const coordinatorFallback = String(transcript?.coordinatorText || '').trim();
  const hasCoordinatorContent = coordinatorEvents.length > 0 || Boolean(coordinatorFallback);
  const hasContent =
    sortedGates.length > 0 ||
    tasks.length > 0 ||
    sortedMessages.length > 0 ||
    hasCoordinatorContent ||
    workers.length > 0;

  if (!transcript) {
    if (error) {
      return (
        <div className="ao-stream" data-testid="session-stream">
          <div className="ao-stream-state is-error">
            <strong>会话读取失败</strong>
            <p role="alert">{error}</p>
            <button
              type="button"
              className="ao-stream-retry"
              disabled={loading}
              aria-busy={loading ? true : undefined}
              onClick={onRetry}
            >
              {loading ? '正在重试…' : '重试'}
            </button>
          </div>
        </div>
      );
    }
    if (loading) {
      return (
        <div className="ao-stream" data-testid="session-stream" aria-busy="true">
          <div className="ao-stream-state" role="status" aria-live="polite">
            <span className="ao-stream-loading-mark" aria-hidden="true" />
            <p>正在读取会话…</p>
          </div>
        </div>
      );
    }
    return (
      <div className="ao-stream" data-testid="session-stream">
        <div className="ao-stream-state" role="status">
          <span className="ao-stream-state-star" aria-hidden="true">
            ✦
          </span>
          <strong>还没有选中的运行</strong>
          <p>请选择一个运行，或使用“新建运行”创建任务。</p>
          <button type="button" className="ao-stream-retry" disabled={loading} onClick={onRetry}>
            重试
          </button>
        </div>
      </div>
    );
  }

  function showEarlierMessages() {
    const scroller = streamRef.current;
    if (scroller) {
      messageScrollAnchorRef.current = {
        top: scroller.scrollTop,
        height: scroller.scrollHeight
      };
    }
    const nextCount = Math.min(sortedMessages.length, visibleMessages.length + MESSAGE_PAGE_SIZE);
    setMessageWindowCount(nextCount > MESSAGE_PAGE_SIZE ? nextCount : null);
  }

  function handleStreamScroll(event: ReactUIEvent<HTMLDivElement>) {
    const node = event.currentTarget;
    wasAtBottomRef.current =
      node.scrollHeight - node.scrollTop - node.clientHeight <= STREAM_BOTTOM_THRESHOLD_PX;
  }

  function handleRetried(response: Record<string, unknown>) {
    const candidate = isRecord(response.dispatch) ? response.dispatch : {};
    const newId = normalizeText(candidate.id);
    const newStatus = normalizeText(candidate.status);
    const route = [
      normalizeText(candidate.providerId),
      normalizeText(candidate.model),
      normalizeText(candidate.effort)
    ].filter(Boolean);
    const noticeBits = [
      '重试已启动',
      newId ? `新 dispatch ${newId}` : '',
      newStatus ? statusLabel(newStatus) : '',
      route.length ? route.join(' / ') : ''
    ].filter(Boolean);
    setRetryNotice(noticeBits.join(' · '));
    refreshTranscriptAfterAction();
  }

  function handleTaskViewKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const nextView: TaskView =
      event.key === 'Home'
        ? 'list'
        : event.key === 'End'
          ? 'graph'
          : taskView === 'list'
            ? 'graph'
            : 'list';
    setTaskView(nextView);
    (nextView === 'list' ? taskListTabRef : taskGraphTabRef).current?.focus();
  }

  return (
    <div
      ref={streamRef}
      className="ao-stream"
      data-testid="session-stream"
      aria-busy={loading ? true : undefined}
      onScroll={handleStreamScroll}
    >
      <div className="ao-stream-toolbar" data-testid="stream-toolbar">
        <span className="ao-stream-toolbar-label">会话记录</span>
        <div className="ao-stream-toolbar-actions">
          {hasOmittedHistory ? (
            <span className="ao-stream-chip is-warning" data-testid="history-omitted-chip">
              含省略历史
            </span>
          ) : null}
          <button
            type="button"
            className="ao-stream-history-button"
            data-testid="open-history"
            aria-label="打开历史回读与全文检索"
            onClick={(event) => {
              historyReturnFocusRef.current = event.currentTarget;
              setHistoryOpen(true);
            }}
          >
            历史回读
          </button>
        </div>
      </div>

      {retryNotice ? (
        <div className="ao-stream-notice" role="status" data-testid="retry-success-notice">
          {retryNotice}
        </div>
      ) : null}

      {error ? (
        <div className="ao-stream-error-bar" data-testid="stream-error-bar">
          <span role="alert">{error}</span>
          <button
            type="button"
            className="ao-stream-retry"
            disabled={loading}
            aria-busy={loading ? true : undefined}
            onClick={onRetry}
          >
            {loading ? '正在重试…' : '重试'}
          </button>
        </div>
      ) : null}

      {sortedGates.length ? (
        <section className="ao-stream-section" aria-labelledby="ao-gates-heading">
          <div className="ao-stream-section-head">
            <h2 id="ao-gates-heading">{openGateCount ? '需要你处理' : 'Gate 记录'}</h2>
            <span>
              {openGateCount ? `${openGateCount} 项待处理` : `${sortedGates.length} 项已处理`}
            </span>
          </div>
          {gateWindowActive && resolvedGates.length > GATE_RESOLVED_PAGE_SIZE ? (
            <div className="ao-window-bar" data-testid="stream-gate-window">
              <span className="ao-window-summary" role="status">
                已显示最新 {visibleResolvedGates.length} / 共 {resolvedGates.length} 个已解决 Gate
                {openGateCount ? ` · ${openGateCount} 项待处理全部显示` : ''}
              </span>
              {hiddenResolvedCount > 0 ? (
                <button
                  type="button"
                  className="ao-window-more"
                  data-testid="stream-more-gates"
                  aria-controls="ao-gate-stack"
                  aria-expanded={gateResolvedPage > 1}
                  onClick={() => setGateResolvedPage((page) => page + 1)}
                >
                  显示更早的 {Math.min(GATE_RESOLVED_PAGE_SIZE, hiddenResolvedCount)} 个已解决 Gate
                </button>
              ) : null}
            </div>
          ) : null}
          <div id="ao-gate-stack" className="ao-gate-stack" data-testid="gate-stack">
            {visibleGates.map((gate) => (
              <MemoGateCard
                key={gate.id ? `gate-${gate.id}` : `gate-index-${sortedGates.indexOf(gate)}`}
                gate={gate}
                onResolve={onResolveGate}
              />
            ))}
          </div>
        </section>
      ) : null}

      {tasks.length ? (
        <section className="ao-stream-section" aria-labelledby="ao-tasks-heading">
          <div className="ao-stream-section-head">
            <h2 id="ao-tasks-heading">任务</h2>
            <span>{tasks.length} 项</span>
            <div
              className="ao-task-view-tabs"
              role="tablist"
              aria-label="任务视图"
              data-testid="task-view-tablist"
            >
              <button
                ref={taskListTabRef}
                id="ao-task-tab-list"
                type="button"
                role="tab"
                className="ao-task-view-tab"
                data-testid="task-view-list-tab"
                aria-selected={taskView === 'list'}
                aria-controls="ao-task-panel-list"
                tabIndex={taskView === 'list' ? 0 : -1}
                onClick={() => setTaskView('list')}
                onKeyDown={handleTaskViewKeyDown}
              >
                任务列表
              </button>
              <button
                ref={taskGraphTabRef}
                id="ao-task-tab-graph"
                type="button"
                role="tab"
                className="ao-task-view-tab"
                data-testid="task-view-graph-tab"
                aria-selected={taskView === 'graph'}
                aria-controls="ao-task-panel-graph"
                tabIndex={taskView === 'graph' ? 0 : -1}
                onClick={() => setTaskView('graph')}
                onKeyDown={handleTaskViewKeyDown}
              >
                依赖图
              </button>
            </div>
          </div>
          {taskWindowActive ? (
            <div className="ao-window-bar" data-testid="stream-task-window">
              <span className="ao-window-summary" role="status">
                显示前 {visibleTasks.length} / 共 {tasks.length} 项
              </span>
            </div>
          ) : null}
          {taskView === 'list' ? (
            <div
              id="ao-task-panel-list"
              className="ao-task-panel"
              role="tabpanel"
              aria-labelledby="ao-task-tab-list"
              data-testid="task-list-view"
            >
              <div className="ao-task-list">
                {visibleTasks.map((task, index) => (
                  <TaskCard key={task.id || `task-${index}`} task={task} />
                ))}
              </div>
            </div>
          ) : (
            <div
              id="ao-task-panel-graph"
              className="ao-task-panel"
              role="tabpanel"
              aria-labelledby="ao-task-tab-graph"
              data-testid="task-dag-view"
            >
              <TaskDag
                tasks={visibleTasks}
                selectedTaskId={selectedTaskId}
                onSelectTask={setSelectedTaskId}
                totalTaskCount={tasks.length}
              />
            </div>
          )}
        </section>
      ) : null}

      {sortedMessages.length ? (
        <section className="ao-stream-section" aria-labelledby="ao-messages-heading">
          <div className="ao-stream-section-head">
            <h2 id="ao-messages-heading">会话消息</h2>
            <span>{sortedMessages.length} 条</span>
          </div>
          {messageWindowActive ? (
            <div className="ao-window-bar" data-testid="stream-message-window">
              <span className="ao-window-summary" role="status">
                已显示最新 {visibleMessages.length} / 共 {sortedMessages.length} 条
              </span>
              {hiddenMessageCount > 0 ? (
                <button
                  type="button"
                  className="ao-window-more"
                  data-testid="stream-more-messages"
                  aria-controls="ao-message-list"
                  aria-expanded={effectiveMessageCount > MESSAGE_PAGE_SIZE}
                  onClick={showEarlierMessages}
                >
                  显示更早的 {Math.min(MESSAGE_PAGE_SIZE, hiddenMessageCount)} 条消息
                </button>
              ) : null}
            </div>
          ) : null}
          <div id="ao-message-list" className="ao-message-list">
            {visibleMessages.map((message, index) => (
              <MessageCard
                key={message.id || `message-${visibleMessageStart + index}`}
                message={message}
              />
            ))}
          </div>
        </section>
      ) : null}

      {hasCoordinatorContent ? (
        <section className="ao-stream-section" aria-labelledby="ao-coordinator-heading">
          <div className="ao-stream-section-head">
            <h2 id="ao-coordinator-heading">协调者执行过程</h2>
            {transcript.run?.coordinatorStatus ? (
              <span>{coordinatorStatusLabel(transcript.run.coordinatorStatus)}</span>
            ) : null}
          </div>
          <article className="ao-coordinator-card" data-testid="coordinator-run">
            <header className="ao-coordinator-head">
              <strong>{transcript.run?.coordinatorAgent || '协调者'}</strong>
              {transcript.run?.coordinatorTurns ? (
                <span>{transcript.run.coordinatorTurns} 轮</span>
              ) : null}
            </header>
            {coordinatorOmitted ? (
              <p className="ao-stream-omitted" role="status">
                已省略前 {coordinatorOmitted} 条较早事件，仅显示最近 {MAX_COORDINATOR_EVENTS} 条。
              </p>
            ) : null}
            {coordinatorEvents.length ? (
              <EventList events={visibleCoordinatorEvents} />
            ) : (
              <div className="ao-event-text">
                <MarkdownMessage text={coordinatorFallback} />
              </div>
            )}
            {transcript.run?.coordinatorError ? (
              <p className="ao-worker-error" role="alert">
                {transcript.run.coordinatorError}
              </p>
            ) : null}
          </article>
        </section>
      ) : null}

      {workers.length ? (
        <section className="ao-stream-section" aria-labelledby="ao-workers-heading">
          <div className="ao-stream-section-head">
            <h2 id="ao-workers-heading">Workers</h2>
            <span>{workers.length} 个</span>
          </div>
          {workerWindowActive ? (
            <div className="ao-window-bar" data-testid="stream-worker-window">
              <span className="ao-window-summary" role="status">
                已显示最新 {visibleWorkers.length} / 共 {workers.length} 个 Worker
              </span>
              {hiddenWorkerCount > 0 && moreWorkerCount > 0 ? (
                <button
                  type="button"
                  className="ao-window-more"
                  data-testid="stream-more-workers"
                  aria-controls="ao-worker-list"
                  aria-expanded={workerPageCount > 1}
                  onClick={() => setWorkerPageCount((page) => page + 1)}
                >
                  显示更早的 {moreWorkerCount} 个 Worker
                </button>
              ) : null}
            </div>
          ) : null}
          <div id="ao-worker-list" className="ao-worker-list">
            {visibleWorkers.map((worker) => (
              <WorkerCard
                key={worker.id}
                worker={worker}
                task={worker.taskId ? taskById.get(worker.taskId) : undefined}
                childWorkers={childrenByParentId.get(worker.id) || EMPTY_WORKERS}
                waitInfo={waitInfoById.get(worker.id) ?? null}
                workers={workers}
                transcript={transcript}
                threadOpen={openThreadId === worker.id}
                onToggleThread={handleToggleThread}
                onCloseThread={handleCloseThread}
                onRequestRetry={openRetryDialog}
              />
            ))}
          </div>
        </section>
      ) : null}

      {!hasContent ? (
        <div className="ao-stream-state" data-testid="stream-empty">
          <span className="ao-stream-state-star" aria-hidden="true">
            ✦
          </span>
          <p role="status">当前运行还没有会话内容。</p>
          <button
            type="button"
            className="ao-stream-retry"
            disabled={loading}
            aria-busy={loading ? true : undefined}
            onClick={onRetry}
          >
            {loading ? '正在刷新…' : '刷新会话'}
          </button>
        </div>
      ) : null}

      {retryTarget ? (
        <RetryDialog
          open
          dispatch={retryTarget.dispatch}
          task={retryTarget.task}
          providers={retryTarget.providers}
          returnFocusTo={retryReturnFocusRef.current}
          onClose={() => setRetryTarget(null)}
          onRetried={handleRetried}
        />
      ) : null}

      {historyOpen ? (
        <HistoryModal
          open
          runId={transcript.run.id}
          handoffs={handoffs}
          initialHandoffId={preferredHandoffId}
          returnFocusTo={historyReturnFocusRef.current}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </div>
  );
}
