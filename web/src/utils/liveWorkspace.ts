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
const REVIEW_TASK_STATUSES = new Set(['review', 'in_review', 'awaiting_review']);
const ACTIVE_TASK_STATUSES = new Set([
  'running',
  'working',
  'in_progress',
  'starting',
  'dispatched',
  'racing'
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
  review: number;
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
  actionTitle?: string;
  actionSnippet?: string;
}

export interface ActivityItem {
  id: string;
  kind: 'task' | 'worker' | 'gate' | 'coordinator';
  tone: 'neutral' | 'success' | 'danger' | 'warning' | 'accent';
  title: string;
  detail: string;
  snippet?: string;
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
  let review = 0;
  let failed = 0;
  let active = 0;
  let pending = 0;
  for (const task of rows) {
    const status = normalizeStatus(task?.status);
    if (DONE_TASK_STATUSES.has(status)) done += 1;
    else if (REVIEW_TASK_STATUSES.has(status)) review += 1;
    else if (FAILED_TASK_STATUSES.has(status)) failed += 1;
    else if (ACTIVE_TASK_STATUSES.has(status)) active += 1;
    else pending += 1;
  }
  const total = rows.length;
  // Work in review is finished from the executor's side; count it as progress
  // while still reporting it separately from accepted ("done") tasks.
  const settled = done + review;
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((settled / total) * 100))) : 0;
  return { total, done, review, failed, active, pending, percent };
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

function truncateText(value: unknown, max: number): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

const CODE_LINE_RE = new RegExp(
  [
    '^\\+',
    '^@@',
    '^diff --git ',
    '^Index: ',
    '^---\\s',
    '^\\+\\+\\+\\s',
    '^(?:import|from|export|const|let|var|function|return|class|interface|type|def|async|await|if|for|while|switch|case|try|catch|except|raise|with|lambda|yield|new|using|namespace|public|private|protected|static)\\b',
    '^[{}()\\[\\];,]+',
    '^<[/!?a-zA-Z]',
    '^\\s*[\\w"\'`.-]+\\s*[:=]\\s*.*[,;{}\\[\\]]?\\s*$'
  ].join('|')
);

function isCodeLikeLine(line: string): boolean {
  if (!line) return true;
  if (CODE_LINE_RE.test(line)) return true;
  const symbols = (line.match(/[{}();=<>[\]]/g) || []).length;
  return symbols >= 3 && symbols / line.length > 0.12;
}

function proseFromText(value: unknown, max = 140): string {
  const lines = String(value ?? '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length < 4 || isCodeLikeLine(line)) continue;
    const cleaned = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*•]\s+/, '')
      .replace(/^>\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (cleaned.length < 4 || isCodeLikeLine(cleaned)) continue;
    return truncateText(cleaned, max);
  }
  return '';
}

function summarizeCommand(value: unknown, max = 120): string {
  let text = String(value ?? '').trim();
  if (!text) return '';
  const wrapped = text.match(
    /^\/(?:bin\/)?(?:zsh|bash|sh)\s+-(?:l?c)\s+(['"])([\s\S]*)\1(?:\s+in\s+.*)?$/
  );
  if (wrapped) text = wrapped[2];
  text = text.replace(/^export\s+PATH=(?:"[^"]*"|'[^']*'|\S+)\s*;\s*/i, '');
  return truncateText(text, max);
}

export interface WorkerActionSummary {
  title: string;
  snippet: string;
}

export function summarizeWorkerEvent(
  event: Record<string, unknown> | null | undefined
): WorkerActionSummary | null {
  if (!event) return null;
  const kind = normalizeStatus(event.kind);
  if (kind === 'tool') {
    const name = truncateText(event.name || '命令', 24) || '命令';
    const command = summarizeCommand(event.command);
    const output = proseFromText(event.output, 110);
    const snippet = command || output;
    if (!snippet) return null;
    return { title: `运行 ${name}`, snippet };
  }
  if (kind === 'text' || kind === 'assistant' || kind === 'message') {
    const prose = proseFromText(event.text, 140);
    if (!prose) return null;
    return { title: '最新进展', snippet: prose };
  }
  return null;
}

function workerActionSummary(worker: Dispatch | null | undefined): WorkerActionSummary | null {
  const events = Array.isArray(worker?.events) ? worker.events : [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const summary = summarizeWorkerEvent(events[index] as Record<string, unknown>);
    if (summary) return summary;
  }
  return null;
}

function workerProseSnippet(worker: Dispatch | null | undefined): string {
  const events = Array.isArray(worker?.events) ? worker.events : [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as Record<string, unknown>;
    const kind = normalizeStatus(event?.kind);
    if (kind !== 'text' && kind !== 'assistant' && kind !== 'message') continue;
    const prose = proseFromText(event.text, 140);
    if (prose) return prose;
  }
  return '';
}

interface WorkerTiming {
  startedMs: number | null;
  startedIso: string;
  endedMs: number | null;
  endedIso: string;
}

// Real bridge worker rows often omit startedAt/endedAt; the persisted run
// messages ("Worker started", "Dispatch completed") carry exact timestamps.
function workerTimingMap(transcript: Transcript): Map<string, WorkerTiming> {
  const map = new Map<string, WorkerTiming>();
  const messages = Array.isArray(transcript.messages) ? transcript.messages : [];
  const ensure = (id: string): WorkerTiming => {
    let row = map.get(id);
    if (!row) {
      row = { startedMs: null, startedIso: '', endedMs: null, endedIso: '' };
      map.set(id, row);
    }
    return row;
  };
  for (const message of messages) {
    const dispatchId = String(message?.dispatchId ?? '');
    if (!dispatchId) continue;
    const time = parseTimestamp(message?.createdAt);
    if (time === null) continue;
    const subject = normalizeStatus(message?.subject);
    const type = normalizeStatus(message?.type);
    const body = normalizeStatus(message?.body);
    const createdAt = String(message?.createdAt ?? '');
    if (
      subject === 'worker started' ||
      subject === 'worker-started' ||
      subject === 'dispatch started'
    ) {
      const row = ensure(dispatchId);
      if (row.startedMs === null) {
        row.startedMs = time;
        row.startedIso = createdAt;
      }
      continue;
    }
    const completed =
      subject.includes('completed') || (type === 'completion' && body === 'completed');
    const failed = subject.includes('failed') || subject.includes('failure') || body === 'failed';
    const stopped = subject.includes('stopped');
    const superseded = subject.includes('superseded');
    if (completed || failed || stopped || superseded) {
      const row = ensure(dispatchId);
      row.endedMs = time;
      row.endedIso = createdAt;
    }
  }
  return map;
}

export function computeActiveWork(
  transcript: Transcript | null | undefined,
  nowMs: number
): ActiveWorkItem[] {
  if (!transcript) return [];
  const titles = taskTitleById(transcript.tasks);
  const timings = workerTimingMap(transcript);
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
    const workerId = String(worker?.id ?? `worker-${items.length}`);
    const taskId = String(worker?.taskId ?? '');
    const timing = timings.get(workerId);
    const startedAtMs = parseTimestamp(worker?.startedAt) ?? timing?.startedMs ?? null;
    const action = workerActionSummary(worker);
    items.push({
      id: workerId,
      kind: 'worker',
      label: shortText(worker?.agentName || worker?.id || 'Worker', 40),
      status,
      taskTitle: taskId ? titles.get(taskId) || '' : '',
      startedAtMs,
      elapsedMs: startedAtMs === null ? null : Math.max(0, nowMs - startedAtMs),
      ...(action ? { actionTitle: action.title, actionSnippet: action.snippet } : {})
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
  const timings = workerTimingMap(transcript);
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
    } else if (updated !== null && REVIEW_TASK_STATUSES.has(status)) {
      pushHistory({
        id: `task-review:${taskId}`,
        kind: 'task',
        tone: 'warning',
        title: '任务待验收',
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
    const item: ActivityItem = {
      id: `live:${work.id}`,
      kind: work.kind,
      tone: 'accent',
      title: work.actionTitle || title,
      detail: work.taskTitle ? `${work.label} · ${work.taskTitle}` : work.label,
      timeMs: work.startedAtMs,
      timestamp: '',
      durationMs: work.elapsedMs,
      active: true
    };
    if (work.actionSnippet) item.snippet = work.actionSnippet;
    live.push(item);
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
    const timing = timings.get(workerId);
    const startedIso = String(worker?.startedAt || timing?.startedIso || '');
    const started = parseTimestamp(startedIso);
    if (started !== null) {
      pushHistory({
        id: `worker-start:${workerId}`,
        kind: 'worker',
        tone: 'neutral',
        title: '开始执行',
        detail,
        timeMs: started,
        timestamp: startedIso,
        durationMs: null,
        active: false
      });
    }
    if (!TERMINAL_DISPATCH_STATUSES.has(status)) continue;
    const endedIso = String(worker?.endedAt || worker?.updatedAt || timing?.endedIso || '');
    const ended = parseTimestamp(endedIso);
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
    const completion: ActivityItem = {
      id: `worker-${status}:${workerId}`,
      kind: 'worker',
      tone,
      title,
      detail,
      timeMs: ended,
      timestamp: endedIso,
      durationMs: started !== null && ended >= started ? ended - started : null,
      active: false
    };
    const snippet = workerProseSnippet(worker) || workerActionSummary(worker)?.snippet || '';
    if (snippet) completion.snippet = snippet;
    pushHistory(completion);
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
