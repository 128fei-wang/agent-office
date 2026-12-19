import type {
  AgentSessionWorkActivity,
  AgentSessionWorkResponse,
  AgentSessionWorkRun,
  AgentSessionWorkSummary
} from '../../api/types';

export type ActivityTone = 'active' | 'waiting' | 'failed' | 'done' | 'idle';

const ACTIVITY_KIND_LABELS: Readonly<Record<string, string>> = {
  run: 'Run 活动',
  run_created: '创建 Run',
  run_started: 'Run 开始',
  run_status: 'Run 状态',
  run_updated: 'Run 状态变化',
  run_completed: 'Run 完成',
  run_done: 'Run 完成',
  run_failed: 'Run 失败',
  run_cancelled: 'Run 已取消',
  run_canceled: 'Run 已取消',
  run_paused: 'Run 已暂停',
  task: 'Task 活动',
  task_created: '创建 Task',
  task_started: 'Task 开始',
  task_dispatched: 'Task 已派发',
  task_review: 'Task 待验收',
  task_completed: 'Task 完成',
  task_done: 'Task 完成',
  task_failed: 'Task 失败',
  task_blocked: 'Task 阻塞',
  dispatch: 'Worker 派发',
  dispatch_started: 'Worker 开始',
  dispatch_completed: 'Worker 完成',
  dispatch_failed: 'Worker 失败',
  worker: 'Worker 活动',
  worker_created: '创建 Worker',
  worker_dispatched: '派发 Worker',
  worker_started: 'Worker 开始',
  worker_tool: 'Worker 工具',
  worker_ask: 'Worker 提问',
  worker_approval: 'Worker 审批',
  worker_gate: 'Worker 审批',
  worker_waiting: 'Worker 等待',
  worker_done: 'Worker 完成',
  worker_completed: 'Worker 完成',
  worker_failed: 'Worker 失败',
  worker_stopped: 'Worker 停止',
  worker_status: 'Worker 状态',
  worker_message: 'Worker 消息',
  tool: '工具调用',
  tool_call: '工具调用',
  tool_use: '工具调用',
  tool_used: '工具调用',
  tool_result: '工具结果',
  gate: '审批 Gate',
  gate_open: '待处理 Gate',
  gate_opened: '待处理 Gate',
  gate_waiting: '等待审批',
  gate_resolved: '审批已解决',
  gate_approved: '审批已通过',
  gate_rejected: '审批已拒绝',
  gate_expired: '审批已过期',
  gate_failed: '审批失败'
};

const EMPTY_SUMMARY: AgentSessionWorkSummary = {
  activeRuns: 0,
  activeWorkers: 0,
  waitingGates: 0,
  failedWorkers: 0
};

const TONE_PRIORITY: Readonly<Record<ActivityTone, number>> = {
  idle: 0,
  done: 1,
  active: 2,
  failed: 3,
  waiting: 4
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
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

function normalizeOk(value: unknown, hasSource: boolean): boolean {
  if (!hasSource) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized !== 'false' && normalized !== '0';
  }
  return true;
}

function normalizeRun(value: unknown): AgentSessionWorkRun | null {
  if (!isRecord(value)) return null;
  const id = normalizeText(value.id);
  if (!id) return null;
  return {
    id,
    objective: normalizeText(value.objective),
    status: normalizeText(value.status),
    taskCount: safeNonNegativeInteger(value.taskCount),
    activeCount: safeNonNegativeInteger(value.activeCount),
    reviewCount: safeNonNegativeInteger(value.reviewCount),
    updatedAt: normalizeText(value.updatedAt)
  };
}

function normalizeActivity(value: unknown): AgentSessionWorkActivity | null {
  if (!isRecord(value)) return null;
  const id = normalizeText(value.id);
  if (!id) return null;
  return {
    id,
    kind: normalizeText(value.kind),
    runId: normalizeText(value.runId),
    taskId: normalizeText(value.taskId),
    dispatchId: normalizeText(value.dispatchId),
    label: normalizeText(value.label),
    detail: normalizeText(value.detail),
    status: normalizeText(value.status),
    at: normalizeText(value.at)
  };
}

function activityTimestamp(activity: AgentSessionWorkActivity): number | null {
  if (!activity.at) return null;
  const parsed = Date.parse(activity.at);
  return Number.isFinite(parsed) ? parsed : null;
}

function sortActivitiesDescending(
  activities: AgentSessionWorkActivity[]
): AgentSessionWorkActivity[] {
  return activities
    .map((activity, index) => ({
      activity,
      index,
      timestamp: activityTimestamp(activity)
    }))
    .sort((left, right) => {
      if (left.timestamp === right.timestamp) return left.index - right.index;
      if (left.timestamp === null) return 1;
      if (right.timestamp === null) return -1;
      return right.timestamp - left.timestamp;
    })
    .map((entry) => entry.activity);
}

function normalizeSummary(value: unknown): AgentSessionWorkSummary {
  if (!isRecord(value)) return { ...EMPTY_SUMMARY };
  return {
    activeRuns: safeNonNegativeInteger(value.activeRuns),
    activeWorkers: safeNonNegativeInteger(value.activeWorkers),
    waitingGates: safeNonNegativeInteger(value.waitingGates),
    failedWorkers: safeNonNegativeInteger(value.failedWorkers)
  };
}

export function normalizeSessionWork(value: unknown): AgentSessionWorkResponse {
  if (!isRecord(value)) {
    return {
      ok: false,
      sessionId: '',
      runs: [],
      activity: [],
      summary: { ...EMPTY_SUMMARY }
    };
  }

  const runs: AgentSessionWorkRun[] = [];
  const runIds = new Set<string>();
  if (Array.isArray(value.runs)) {
    for (const item of value.runs) {
      const run = normalizeRun(item);
      if (!run || runIds.has(run.id)) continue;
      runIds.add(run.id);
      runs.push(run);
    }
  }

  const activities: AgentSessionWorkActivity[] = [];
  const activityIds = new Set<string>();
  if (Array.isArray(value.activity)) {
    for (const item of value.activity) {
      const activity = normalizeActivity(item);
      if (!activity || activityIds.has(activity.id)) continue;
      activityIds.add(activity.id);
      activities.push(activity);
    }
  }

  return {
    ok: normalizeOk(value.ok, true),
    sessionId: normalizeText(value.sessionId),
    runs,
    activity: sortActivitiesDescending(activities),
    summary: normalizeSummary(value.summary)
  };
}

export function activityKindLabel(kind: string): string {
  const raw = typeof kind === 'string' ? kind.trim() : '';
  if (!raw) return '活动';
  const normalized = raw
    .toLowerCase()
    .replace(/[\s./-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ACTIVITY_KIND_LABELS[normalized] || raw;
}

function toneForString(value: string): ActivityTone {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s./-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!normalized) return 'idle';

  const tokens = new Set(normalized.split('_').filter(Boolean));
  const hasAny = (values: readonly string[]) => values.some((item) => tokens.has(item));

  if (
    hasAny(['waiting', 'wait', 'pending', 'review', 'reviewing', 'blocked', 'paused', 'open']) ||
    normalized.includes('waiting') ||
    normalized.includes('pending') ||
    normalized.includes('approval') ||
    normalized.includes('permission')
  ) {
    return 'waiting';
  }

  if (
    hasAny(['failed', 'fail', 'failure', 'error', 'errored', 'rejected', 'expired']) ||
    normalized.includes('failed') ||
    normalized.includes('error')
  ) {
    return 'failed';
  }

  if (
    hasAny([
      'active',
      'running',
      'starting',
      'dispatched',
      'queued',
      'delivering',
      'working',
      'waking',
      'processing',
      'in_progress'
    ]) ||
    normalized.includes('active') ||
    normalized.includes('running')
  ) {
    return 'active';
  }

  if (
    hasAny([
      'done',
      'completed',
      'complete',
      'succeeded',
      'success',
      'passed',
      'approved',
      'resolved',
      'met',
      'closed',
      'finished'
    ]) ||
    normalized.includes('done') ||
    normalized.includes('complete')
  ) {
    return 'done';
  }

  return 'idle';
}

function hasPositiveField(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => {
    const value = record[key];
    if (typeof value === 'number') return Number.isFinite(value) && value > 0;
    if (Array.isArray(value)) return value.length > 0;
    return value === true;
  });
}

function toneForRecord(record: Record<string, unknown>): ActivityTone {
  if (
    hasPositiveField(record, [
      'waitingGates',
      'waiting_gates',
      'waiting',
      'pending',
      'openGates',
      'open_gates'
    ])
  ) {
    return 'waiting';
  }
  if (
    hasPositiveField(record, [
      'failedWorkers',
      'failed_workers',
      'failed',
      'errors',
      'errorCount',
      'failureCount'
    ])
  ) {
    return 'failed';
  }
  if (
    hasPositiveField(record, [
      'activeRuns',
      'active_runs',
      'activeWorkers',
      'active_workers',
      'active',
      'running'
    ])
  ) {
    return 'active';
  }
  if (hasPositiveField(record, ['completed', 'done', 'completedCount'])) {
    return 'done';
  }

  for (const key of ['status', 'state', 'kind', 'type']) {
    const value = record[key];
    if (typeof value !== 'string') continue;
    const tone = toneForString(value);
    if (tone !== 'idle') return tone;
  }
  return 'idle';
}

export function activityTone(value: unknown): ActivityTone {
  if (Array.isArray(value)) {
    let result: ActivityTone = 'idle';
    for (const item of value) {
      const tone = activityTone(item);
      if (TONE_PRIORITY[tone] > TONE_PRIORITY[result]) result = tone;
      if (result === 'waiting') break;
    }
    return result;
  }
  if (isRecord(value)) return toneForRecord(value);
  if (typeof value === 'string') return toneForString(value);
  return 'idle';
}
