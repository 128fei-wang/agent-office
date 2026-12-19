import type {
  AgentSessionWorkerGate,
  AgentSessionWorkerLiveness,
  AgentSessionWorkerRun,
  AgentSessionWorkerSummary,
  AgentSessionWorkerSummaryCounts,
  AgentSessionWorkerToolCall,
  AgentSessionWorkersResponse
} from '../../api/types';

export type WorkerTone = 'waiting' | 'review' | 'failed' | 'active' | 'done' | 'idle';
export type WorkerCountKey = 'waiting' | 'active' | 'review' | 'failed' | 'done';

export interface WorkerCountItem {
  key: WorkerCountKey;
  label: string;
  tone: WorkerTone;
  count: number;
  text: string;
}

const WORKER_STATUS_LABELS: Readonly<Record<string, string>> = {
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
  superseded: '已被替代',
  pending: '待派发'
};

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped', 'superseded']);
const ACTIVE_STATUSES = new Set(['queued', 'starting', 'running']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeToken(value: unknown): string {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[\s./-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizeOk(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized !== 'false' && normalized !== '0';
  }
  return true;
}

function safeBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || !normalized) return false;
  }
  return fallback;
}

function safeNonNegativeInteger(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeLiveness(value: unknown): AgentSessionWorkerLiveness {
  if (!isRecord(value)) return { state: 'unverifiable', proof: '' };
  return {
    ...value,
    state: normalizeText(value.state) || 'unverifiable',
    proof: normalizeText(value.proof)
  };
}

function normalizeGate(value: unknown): AgentSessionWorkerGate | null {
  if (!isRecord(value)) return null;
  const gate: AgentSessionWorkerGate = {
    id: normalizeText(value.id),
    kind: normalizeText(value.kind),
    question: normalizeText(value.question),
    options: normalizeStringList(value.options),
    status: normalizeText(value.status),
    taskId: normalizeText(value.taskId)
  };
  const dispatchId = normalizeText(value.dispatchId);
  const agentName = normalizeText(value.agentName);
  const createdAt = normalizeText(value.createdAt);
  const resolvedAt = normalizeText(value.resolvedAt);
  const resolution = normalizeText(value.resolution);
  if (dispatchId) gate.dispatchId = dispatchId;
  if (agentName) gate.agentName = agentName;
  if (createdAt) gate.createdAt = createdAt;
  if (resolvedAt) gate.resolvedAt = resolvedAt;
  if (resolution) gate.resolution = resolution;
  return gate;
}

function normalizeToolCall(value: unknown): AgentSessionWorkerToolCall | null {
  if (!isRecord(value)) return null;
  const call: AgentSessionWorkerToolCall = {
    tool: normalizeText(value.tool) || '工具调用',
    result: normalizeText(value.result),
    ok: safeBoolean(value.ok, true)
  };
  const id = normalizeText(value.id);
  const at = normalizeText(value.at);
  if (id) call.id = id;
  if (value.args !== undefined) call.args = value.args;
  if (at) call.at = at;
  return call;
}

function isOpenGate(gate: AgentSessionWorkerGate): boolean {
  const status = normalizeToken(gate.status);
  return !status || status === 'open';
}

function normalizeWorker(value: unknown): AgentSessionWorkerSummary | null {
  if (!isRecord(value)) return null;
  const dispatchId = normalizeText(value.dispatchId);
  const taskId = normalizeText(value.taskId);
  if (!dispatchId && !taskId) return null;

  const gates: AgentSessionWorkerGate[] = [];
  if (Array.isArray(value.gates)) {
    for (const item of value.gates) {
      const gate = normalizeGate(item);
      if (gate) gates.push(gate);
    }
  }

  const openGateCount =
    value.openGateCount === undefined || value.openGateCount === null
      ? gates.filter(isOpenGate).length
      : safeNonNegativeInteger(value.openGateCount);
  const gateOpen =
    value.gateOpen === undefined || value.gateOpen === null
      ? openGateCount > 0
      : safeBoolean(value.gateOpen);

  const toolCalls: AgentSessionWorkerToolCall[] = [];
  if (Array.isArray(value.toolCalls)) {
    for (const item of value.toolCalls) {
      const call = normalizeToolCall(item);
      if (call) toolCalls.push(call);
    }
  }

  return {
    dispatchId,
    runId: normalizeText(value.runId),
    runObjective: normalizeText(value.runObjective),
    taskId,
    title: normalizeText(value.title),
    specPreview: normalizeText(value.specPreview),
    agentName: normalizeText(value.agentName) || 'Worker',
    status: normalizeText(value.status) || 'pending',
    taskStatus: normalizeText(value.taskStatus),
    attempt: safeNonNegativeInteger(value.attempt),
    createdAt: normalizeText(value.createdAt),
    startedAt: normalizeText(value.startedAt),
    endedAt: normalizeText(value.endedAt),
    elapsedMs: safeNonNegativeInteger(value.elapsedMs),
    liveness: normalizeLiveness(value.liveness),
    waitingOnHuman: safeBoolean(value.waitingOnHuman, openGateCount > 0 || gateOpen),
    gateOpen,
    openGateCount,
    gates,
    toolCount: safeNonNegativeInteger(value.toolCount),
    toolCalls,
    outputTail: normalizeText(value.outputTail),
    diffStat: normalizeText(value.diffStat),
    changedFiles: normalizeStringList(value.changedFiles),
    tests: normalizeText(value.tests),
    error: normalizeText(value.error),
    failedStage: normalizeText(value.failedStage),
    codeRunId: normalizeText(value.codeRunId),
    retryOf: normalizeText(value.retryOf),
    circuitBroken: safeBoolean(value.circuitBroken),
    released: safeBoolean(value.released),
    releaseState: normalizeText(value.releaseState),
    reviewReady: safeBoolean(value.reviewReady),
    permissionMode: normalizeText(value.permissionMode),
    model: normalizeText(value.model),
    effort: normalizeText(value.effort),
    baseBranch: normalizeText(value.baseBranch),
    queuePosition: safeNonNegativeInteger(value.queuePosition),
    queueReason: normalizeText(value.queueReason)
  };
}

function normalizeRun(value: unknown): AgentSessionWorkerRun | null {
  if (!isRecord(value)) return null;
  const id = normalizeText(value.id);
  if (!id) return null;
  return {
    id,
    objective: normalizeText(value.objective),
    status: normalizeText(value.status),
    taskCount: safeNonNegativeInteger(value.taskCount),
    workers: safeNonNegativeInteger(value.workers),
    updatedAt: normalizeText(value.updatedAt),
    createdAt: normalizeText(value.createdAt)
  };
}

function deriveSummary(workers: AgentSessionWorkerSummary[]): AgentSessionWorkerSummaryCounts {
  const summary: AgentSessionWorkerSummaryCounts = {
    total: workers.length,
    active: 0,
    waiting: 0,
    review: 0,
    failed: 0,
    done: 0
  };

  for (const worker of workers) {
    const status = normalizeToken(worker.status);
    if (needsYou(worker)) summary.waiting += 1;
    if (reviewReady(worker)) summary.review += 1;
    if (ACTIVE_STATUSES.has(status)) summary.active += 1;
    if (status === 'failed') summary.failed += 1;
    if (status === 'completed' && !reviewReady(worker)) summary.done += 1;
  }

  return summary;
}

function normalizeSummary(
  value: unknown,
  workers: AgentSessionWorkerSummary[]
): AgentSessionWorkerSummaryCounts {
  const derived = deriveSummary(workers);
  if (!isRecord(value)) return derived;
  return {
    total:
      value.total === undefined || value.total === null
        ? derived.total
        : safeNonNegativeInteger(value.total),
    active:
      value.active === undefined || value.active === null
        ? derived.active
        : safeNonNegativeInteger(value.active),
    waiting:
      value.waiting === undefined || value.waiting === null
        ? derived.waiting
        : safeNonNegativeInteger(value.waiting),
    review:
      value.review === undefined || value.review === null
        ? derived.review
        : safeNonNegativeInteger(value.review),
    failed:
      value.failed === undefined || value.failed === null
        ? derived.failed
        : safeNonNegativeInteger(value.failed),
    done:
      value.done === undefined || value.done === null
        ? derived.done
        : safeNonNegativeInteger(value.done)
  };
}

export function normalizeSessionWorkers(value: unknown): AgentSessionWorkersResponse | null {
  if (!isRecord(value)) return null;

  const runs: AgentSessionWorkerRun[] = [];
  const runIds = new Set<string>();
  if (Array.isArray(value.runs)) {
    for (const item of value.runs) {
      const run = normalizeRun(item);
      if (!run || runIds.has(run.id)) continue;
      runIds.add(run.id);
      runs.push(run);
    }
  }

  const workers: AgentSessionWorkerSummary[] = [];
  const workerIds = new Set<string>();
  if (Array.isArray(value.workers)) {
    for (const item of value.workers) {
      const worker = normalizeWorker(item);
      if (!worker) continue;
      const key = worker.dispatchId || worker.taskId;
      if (workerIds.has(key)) continue;
      workerIds.add(key);
      workers.push(worker);
    }
  }

  const gates: AgentSessionWorkerGate[] = [];
  const gateIds = new Set<string>();
  if (Array.isArray(value.gates)) {
    for (const item of value.gates) {
      const gate = normalizeGate(item);
      if (!gate) continue;
      if (gate.id && gateIds.has(gate.id)) continue;
      if (gate.id) gateIds.add(gate.id);
      gates.push(gate);
    }
  }

  return {
    ok: normalizeOk(value.ok),
    sessionId: normalizeText(value.sessionId),
    runs,
    workers,
    gates,
    summary: normalizeSummary(value.summary, workers)
  };
}

export function workerStatusLabel(status: unknown): string {
  const raw = normalizeText(status);
  if (!raw) return '未知';
  return WORKER_STATUS_LABELS[normalizeToken(raw)] || raw;
}

export function workerStatusTone(status: unknown): WorkerTone {
  const token = normalizeToken(status);
  if (!token) return 'idle';
  if (token === 'waiting' || token === 'blocked' || token.includes('waiting')) {
    return 'waiting';
  }
  if (token === 'review' || token === 'reviewing' || token.includes('review')) {
    return 'review';
  }
  if (
    token === 'failed' ||
    token === 'fail' ||
    token === 'error' ||
    token === 'errored' ||
    token.includes('failed')
  ) {
    return 'failed';
  }
  if (
    ACTIVE_STATUSES.has(token) ||
    token === 'active' ||
    token === 'in_progress' ||
    token === 'dispatched'
  ) {
    return 'active';
  }
  if (token === 'completed' || token === 'done' || token === 'succeeded' || token === 'success') {
    return 'done';
  }
  return 'idle';
}

export function needsYou(
  worker:
    | Pick<AgentSessionWorkerSummary, 'status' | 'waitingOnHuman' | 'openGateCount'>
    | null
    | undefined
): boolean {
  if (!worker) return false;
  if (safeNonNegativeInteger(worker.openGateCount) > 0) return true;
  if (!worker.waitingOnHuman) return false;
  return !TERMINAL_STATUSES.has(normalizeToken(worker.status));
}

export function workerNeedsYou(
  worker:
    | Pick<AgentSessionWorkerSummary, 'status' | 'waitingOnHuman' | 'openGateCount'>
    | null
    | undefined
): boolean {
  return needsYou(worker);
}

export function reviewReady(
  worker: Pick<AgentSessionWorkerSummary, 'reviewReady'> | null | undefined
): boolean {
  return Boolean(worker?.reviewReady);
}

export function workerReviewReady(
  worker: Pick<AgentSessionWorkerSummary, 'reviewReady'> | null | undefined
): boolean {
  return reviewReady(worker);
}

export function isActiveStatus(status: unknown): boolean {
  return ACTIVE_STATUSES.has(normalizeToken(status));
}

export function isActiveWorkerStatus(status: unknown): boolean {
  return isActiveStatus(status);
}

export function workerTone(
  worker:
    | Pick<AgentSessionWorkerSummary, 'status' | 'waitingOnHuman' | 'openGateCount' | 'reviewReady'>
    | null
    | undefined
): WorkerTone {
  if (!worker) return 'idle';
  if (needsYou(worker)) return 'waiting';
  if (reviewReady(worker)) return 'review';
  return workerStatusTone(worker.status);
}

export function formatWorkerDuration(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 1000) return '<1s';

  const totalSeconds = Math.floor(elapsedMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;

  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const seconds = totalSeconds % 60;
    return `${totalMinutes}m ${String(seconds).padStart(2, '0')}s`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

export function workerCountItems(
  summary: Partial<AgentSessionWorkerSummaryCounts> | null | undefined
): WorkerCountItem[] {
  if (!summary) return [];
  const definitions: ReadonlyArray<{
    key: WorkerCountKey;
    label: string;
    tone: WorkerTone;
  }> = [
    { key: 'waiting', label: '待处理', tone: 'waiting' },
    { key: 'active', label: '运行中', tone: 'active' },
    { key: 'review', label: '待验收', tone: 'review' },
    { key: 'failed', label: '失败', tone: 'failed' },
    { key: 'done', label: '完成', tone: 'done' }
  ];

  return definitions.flatMap((definition) => {
    const count = safeNonNegativeInteger(summary[definition.key]);
    if (count <= 0) return [];
    return [
      {
        ...definition,
        count,
        text: `${definition.label} ${count}`
      }
    ];
  });
}

export function formatWorkerCounts(
  summary: Partial<AgentSessionWorkerSummaryCounts> | null | undefined
): string[] {
  return workerCountItems(summary).map((item) => item.text);
}

export function truncateWorkerText(value: unknown, maxLength = 120): string {
  const text = normalizeText(value).replace(/\s+/g, ' ');
  if (!text || !Number.isFinite(maxLength) || maxLength <= 0) return '';
  const characters = Array.from(text);
  if (characters.length <= maxLength) return text;
  return `${characters.slice(0, Math.max(0, maxLength - 1)).join('')}…`;
}

function summarizeToolValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value).replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

function formatToolCall(call: AgentSessionWorkerToolCall): string {
  const tool = truncateWorkerText(call.tool || '工具调用', 80);
  const args = summarizeToolValue(call.args);
  const result = (call.result || '').replace(/\s+/g, ' ').trim();
  if (args && result) return `${tool} · ${args} → ${result}`;
  if (args) return `${tool} · ${args}`;
  if (result) return `${tool} → ${result}`;
  return tool;
}

export function workerLatestActivity(
  worker: Pick<AgentSessionWorkerSummary, 'toolCalls' | 'outputTail'> | null | undefined
): string {
  if (!worker) return '';

  if (Array.isArray(worker.toolCalls) && worker.toolCalls.length > 0) {
    for (let index = worker.toolCalls.length - 1; index >= 0; index -= 1) {
      const call = worker.toolCalls[index];
      if (!call || typeof call !== 'object') continue;
      return truncateWorkerText(formatToolCall(call), 120);
    }
  }

  const lines = normalizeText(worker.outputTail)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return truncateWorkerText(lines[lines.length - 1] || '', 120);
}

export function groupWorkerSortKey(
  worker: Pick<
    AgentSessionWorkerSummary,
    'status' | 'waitingOnHuman' | 'openGateCount' | 'reviewReady'
  >
): number {
  if (needsYou(worker)) return 0;
  if (reviewReady(worker)) return 1;
  const status = normalizeToken(worker.status);
  if (status === 'failed') return 2;
  if (isActiveStatus(status) || status === 'pending') return 3;
  if (status === 'completed') return 4;
  return 5;
}

function workerTimestamp(value: string): number | null {
  const normalized = normalizeText(value);
  if (!normalized) return null;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function sortWorkers<T extends AgentSessionWorkerSummary>(workers: readonly T[]): T[] {
  return workers
    .map((worker, index) => ({
      worker,
      index,
      rank: groupWorkerSortKey(worker),
      timestamp: workerTimestamp(worker.createdAt)
    }))
    .sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      if (left.timestamp !== right.timestamp) {
        if (left.timestamp === null) return 1;
        if (right.timestamp === null) return -1;
        return right.timestamp - left.timestamp;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.worker);
}

export function workerActionHint(
  worker: Pick<
    AgentSessionWorkerSummary,
    'status' | 'waitingOnHuman' | 'openGateCount' | 'reviewReady'
  >
): string {
  if (needsYou(worker)) return '回答 Worker 提问';
  if (reviewReady(worker)) return '验收并合入';
  const status = normalizeToken(worker.status);
  if (status === 'failed') return '查看失败原因并重试';
  if (status === 'running') return '查看实时日志';
  return '查看详情';
}
