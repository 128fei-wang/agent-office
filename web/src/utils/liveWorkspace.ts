import type { Dispatch, Gate, RunSummary, Task, Transcript } from '../api/types';
import { coordinatorStatusLabel } from './format';

export const ACTIVE_COORDINATOR_STATUSES: ReadonlySet<string> = new Set(['working', 'waking']);
export const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  'done',
  'completed',
  'failed',
  'stopped',
  'cancelled',
  'canceled',
  'removed',
  'archived'
]);
export const ACTIVE_WORKER_STATUSES: ReadonlySet<string> = new Set([
  'queued',
  'starting',
  'running',
  'working',
  'waking',
  'dispatched'
]);

const DONE_TASK_STATUSES = new Set([
  'done',
  'completed',
  'merged',
  'accepted',
  'succeeded',
  'success'
]);
const FAILED_TASK_STATUSES = new Set(['failed', 'error', 'cancelled', 'canceled', 'stopped']);
const ACTIVE_TASK_STATUSES = new Set([
  'running',
  'working',
  'in_progress',
  'starting',
  'dispatched',
  'racing',
  'review'
]);
const TERMINAL_DISPATCH_STATUSES = new Set(['completed', 'failed', 'stopped', 'superseded']);
const RESOLVED_GATE_STATUSES = new Set([
  'resolved',
  'approved',
  'rejected',
  'dismissed',
  'expired'
]);
const LIVE_HISTORY_LIMIT = 60;

export interface TaskProgress {
  total: number;
  done: number;
  failed: number;
  active: number;
  pending: number;
  percent: number;
}

export interface SessionTimer {
  label: string;
  anchor: 'session' | 'run';
  live: boolean;
  startAtMs: number;
  endAtMs: number | null;
  elapsedMs: number;
}

export interface ActiveWorkItem {
  id: string;
  kind: 'worker' | 'coordinator';
  label: string;
  status: string;
  taskTitle: string;
  startedAtMs: number | null;
  elapsedMs: number | null;
}

export interface ActivityItem {
  id: string;
  kind: 'task' | 'worker' | 'gate' | 'coordinator';
  tone: 'neutral' | 'success' | 'danger' | 'warning' | 'accent';
  title: string;
  detail: string;
  timeMs: number | null;
  timestamp: string;
  durationMs: number | null;
  active: boolean;
}

export interface TaskActivity {
  live: ActivityItem[];
  history: ActivityItem[];
  total: number;
}

function normalizeStatus(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatElapsed(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSeconds = Math.floor(safe / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600) % 24;
  const days = Math.floor(totalSeconds / 86400);
  if (days > 0) return `${days}天 ${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  if (totalSeconds >= 3600) return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function formatCompactDuration(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSeconds = Math.floor(safe / 1000);
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const remainMinutes = minutes % 60;
  return remainMinutes ? `${hours} 小时 ${remainMinutes} 分` : `${hours} 小时`;
}

export function formatRelativeTime(timeMs: number | null, nowMs: number): string {
  if (timeMs === null || !Number.isFinite(timeMs)) return '';
  const diff = Math.max(0, nowMs - timeMs);
  if (diff < 5000) return '刚刚';
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const date = new Date(timeMs);
  const now = new Date(nowMs);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (date.getFullYear() === now.getFullYear()) return `${month}月${day}日 ${clock}`;
  return `${date.getFullYear()}年${month}月${day}日 ${clock}`;
}

export function formatAbsoluteTime(timeMs: number | null): string {
  if (timeMs === null || !Number.isFinite(timeMs)) return '';
  const date = new Date(timeMs);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours()
  )}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function shortText(value: unknown, max = 96): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function gateKindText(kind: unknown): string {
  const raw = normalizeStatus(kind);
  if (raw === 'approval') return '审批';
  if (raw === 'question') return '提问';
  if (raw === 'push') return '推送确认';
  return raw ? `Gate（${shortText(kind, 24)}）` : 'Gate';
}

export function computeTaskProgress(tasks: Task[] | undefined | null): TaskProgress {
  const rows = Array.isArray(tasks) ? tasks : [];
  let done = 0;
  let failed = 0;
  let active = 0;
  let pending = 0;
  for (const task of rows) {
    const status = normalizeStatus(task?.status);
    if (DONE_TASK_STATUSES.has(status)) done += 1;
    else if (FAILED_TASK_STATUSES.has(status)) failed += 1;
    else if (ACTIVE_TASK_STATUSES.has(status)) active += 1;
    else pending += 1;
  }
  const total = rows.length;
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((done / total) * 100))) : 0;
  return { total, done, failed, active, pending, percent };
}

export function selectSessionTimer(
  run: RunSummary | null | undefined,
  nowMs: number
): SessionTimer | null {
  if (!run) return null;
  const status = normalizeStatus(run.status);
  const terminal = TERMINAL_RUN_STATUSES.has(status);
  const coordinator = normalizeStatus(run.coordinatorStatus);
  const sessionStart = parseTimestamp(run.coordinatorSessionStartedAt);
  if (ACTIVE_COORDINATOR_STATUSES.has(coordinator) && sessionStart !== null) {
    const end = terminal ? (parseTimestamp(run.updatedAt) ?? nowMs) : null;
    const endMs = end !== null && end >= sessionStart ? end : terminal ? nowMs : null;
    return {
      label: '本轮计时',
      anchor: 'session',
      live: endMs === null,
      startAtMs: sessionStart,
      endAtMs: endMs,
      elapsedMs: Math.max(0, (endMs ?? nowMs) - sessionStart)
    };
  }
  const created = parseTimestamp(run.createdAt);
  if (created === null) return null;
  const updated = parseTimestamp(run.updatedAt);
  const endMs = terminal && updated !== null && updated >= created ? updated : null;
  return {
    label: '会话计时',
    anchor: 'run',
    live: !terminal,
    startAtMs: created,
    endAtMs: endMs,
    elapsedMs: Math.max(0, (endMs ?? nowMs) - created)
  };
}

function taskTitleById(tasks: Task[] | undefined | null): Map<string, string> {
  const map = new Map<string, string>();
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const id = String(task?.id ?? '');
    if (!id) continue;
    map.set(id, shortText(task?.title || task?.spec || id, 72));
  }
  return map;
}

function workerRows(transcript: Transcript): Dispatch[] {
  if (Array.isArray(transcript.workers) && transcript.workers.length > 0) return transcript.workers;
  if (Array.isArray(transcript.dispatches)) return transcript.dispatches;
  return [];
}

export function computeActiveWork(
  transcript: Transcript | null | undefined,
  nowMs: number
): ActiveWorkItem[] {
  if (!transcript) return [];
  const titles = taskTitleById(transcript.tasks);
  const items: ActiveWorkItem[] = [];
  const run = transcript.run;
  const coordinator = normalizeStatus(run?.coordinatorStatus);
  if (run && ACTIVE_COORDINATOR_STATUSES.has(coordinator)) {
    const startedAtMs = parseTimestamp(run.coordinatorSessionStartedAt);
    items.push({
      id: 'coordinator',
      kind: 'coordinator',
      label: String(run.coordinatorAgent || '协调者'),
      status: coordinator,
      taskTitle: '',
      startedAtMs,
      elapsedMs: startedAtMs === null ? null : Math.max(0, nowMs - startedAtMs)
    });
  }
  for (const worker of workerRows(transcript)) {
    const status = normalizeStatus(worker?.status);
    if (!ACTIVE_WORKER_STATUSES.has(status)) continue;
    const taskId = String(worker?.taskId ?? '');
    const startedAtMs = parseTimestamp(worker?.startedAt);
    items.push({
      id: String(worker?.id ?? `worker-${items.length}`),
      kind: 'worker',
      label: shortText(worker?.agentName || worker?.id || 'Worker', 40),
      status,
      taskTitle: taskId ? titles.get(taskId) || '' : '',
      startedAtMs,
      elapsedMs: startedAtMs === null ? null : Math.max(0, nowMs - startedAtMs)
    });
  }
  return items;
}

export function buildTaskActivity(
  transcript: Transcript | null | undefined,
  nowMs: number
): TaskActivity {
  if (!transcript) return { live: [], history: [], total: 0 };
  const titles = taskTitleById(transcript.tasks);
  const history: ActivityItem[] = [];
  const pushHistory = (item: ActivityItem) => {
    history.push(item);
  };

  for (const task of Array.isArray(transcript.tasks) ? transcript.tasks : []) {
    const taskId = String(task?.id ?? '');
    if (!taskId) continue;
    const title = titles.get(taskId) || taskId;
    const created = parseTimestamp(task?.createdAt);
    if (created !== null) {
      pushHistory({
        id: `task-created:${taskId}`,
        kind: 'task',
        tone: 'neutral',
        title: '创建任务',
        detail: title,
        timeMs: created,
        timestamp: String(task?.createdAt ?? ''),
        durationMs: null,
        active: false
      });
    }
    const status = normalizeStatus(task?.status);
    const updated = parseTimestamp(task?.updatedAt);
    if (updated !== null && DONE_TASK_STATUSES.has(status)) {
      pushHistory({
        id: `task-done:${taskId}`,
        kind: 'task',
        tone: 'success',
        title: '任务完成',
        detail: title,
        timeMs: updated,
        timestamp: String(task?.updatedAt ?? ''),
        durationMs: created !== null && updated >= created ? updated - created : null,
        active: false
      });
    } else if (updated !== null && FAILED_TASK_STATUSES.has(status)) {
      pushHistory({
        id: `task-failed:${taskId}`,
        kind: 'task',
        tone: 'danger',
        title: '任务失败',
        detail: title,
        timeMs: updated,
        timestamp: String(task?.updatedAt ?? ''),
        durationMs: created !== null && updated >= created ? updated - created : null,
        active: false
      });
    }
  }

  const live: ActivityItem[] = [];
  for (const work of computeActiveWork(transcript, nowMs)) {
    let title = 'Worker 正在执行';
    if (work.kind === 'coordinator') title = `协调者${coordinatorStatusLabel(work.status)}`;
    else if (work.status === 'queued') title = 'Worker 排队中';
    live.push({
      id: `live:${work.id}`,
      kind: work.kind,
      tone: 'accent',
      title,
      detail: work.taskTitle ? `${work.label} · ${work.taskTitle}` : work.label,
      timeMs: work.startedAtMs,
      timestamp: '',
      durationMs: work.elapsedMs,
      active: true
    });
  }

  for (const worker of workerRows(transcript)) {
    const workerId = String(worker?.id ?? '');
    if (!workerId) continue;
    const status = normalizeStatus(worker?.status);
    if (ACTIVE_WORKER_STATUSES.has(status)) continue;
    const taskId = String(worker?.taskId ?? '');
    const taskTitle = taskId ? titles.get(taskId) || '' : '';
    const agent = shortText(worker?.agentName || workerId, 40);
    const detail = taskTitle ? `${agent} · ${taskTitle}` : agent;
    const started = parseTimestamp(worker?.startedAt);
    if (started !== null) {
      pushHistory({
        id: `worker-start:${workerId}`,
        kind: 'worker',
        tone: 'neutral',
        title: '开始执行',
        detail,
        timeMs: started,
        timestamp: String(worker?.startedAt ?? ''),
        durationMs: null,
        active: false
      });
    }
    if (!TERMINAL_DISPATCH_STATUSES.has(status)) continue;
    const ended = parseTimestamp(worker?.endedAt) ?? parseTimestamp(worker?.updatedAt);
    if (ended === null) continue;
    const tone: ActivityItem['tone'] =
      status === 'completed'
        ? 'success'
        : status === 'failed'
          ? 'danger'
          : status === 'stopped'
            ? 'warning'
            : 'neutral';
    const title =
      status === 'completed'
        ? '执行完成'
        : status === 'failed'
          ? '执行失败'
          : status === 'stopped'
            ? '已停止'
            : '已被替代';
    pushHistory({
      id: `worker-${status}:${workerId}`,
      kind: 'worker',
      tone,
      title,
      detail,
      timeMs: ended,
      timestamp: String(worker?.endedAt || worker?.updatedAt || ''),
      durationMs: started !== null && ended >= started ? ended - started : null,
      active: false
    });
  }

  for (const gate of Array.isArray(transcript.gates) ? transcript.gates : []) {
    const gateId = String(gate?.id ?? '');
    if (!gateId) continue;
    const status = normalizeStatus(gate?.status);
    const kind = gateKindText(gate?.kind);
    const agent = shortText(gate?.agentName || '', 40);
    const detail = agent ? `${kind} · ${agent}` : kind;
    const resolvedAt = parseTimestamp(gate?.resolvedAt);
    if (RESOLVED_GATE_STATUSES.has(status) || resolvedAt !== null) {
      if (resolvedAt === null) continue;
      pushHistory({
        id: `gate-resolved:${gateId}`,
        kind: 'gate',
        tone: 'success',
        title: '已处理',
        detail,
        timeMs: resolvedAt,
        timestamp: String(gate?.resolvedAt ?? ''),
        durationMs: null,
        active: false
      });
      continue;
    }
    const createdAt = parseTimestamp(gate?.createdAt);
    if (createdAt === null) continue;
    pushHistory({
      id: `gate-open:${gateId}`,
      kind: 'gate',
      tone: 'warning',
      title: '等待你处理',
      detail,
      timeMs: createdAt,
      timestamp: String(gate?.createdAt ?? ''),
      durationMs: null,
      active: false
    });
  }

  history.sort((a, b) => {
    const at = a.timeMs ?? -Infinity;
    const bt = b.timeMs ?? -Infinity;
    if (at !== bt) return bt - at;
    return a.id.localeCompare(b.id);
  });
  const total = history.length + live.length;
  return { live, history: history.slice(0, LIVE_HISTORY_LIMIT), total };
}

export function findLatestActivity(activity: TaskActivity): ActivityItem | null {
  if (activity.live.length > 0) return activity.live[0];
  return activity.history[0] ?? null;
}

export function countOpenGates(gates: Gate[] | undefined | null): number {
  return (Array.isArray(gates) ? gates : []).filter((gate) => {
    const status = normalizeStatus(gate?.status);
    if (RESOLVED_GATE_STATUSES.has(status)) return false;
    return !parseTimestamp(gate?.resolvedAt);
  }).length;
}
