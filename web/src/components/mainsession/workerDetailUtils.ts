import type {
  AcceptTaskResult,
  AgentSessionWorkerDetail,
  AgentSessionWorkerDetailResponse,
  AgentSessionWorkerEvent,
  AgentSessionWorkerEventsResponse,
  AgentSessionWorkerGate,
  AgentSessionWorkerLiveness,
  AgentSessionWorkerObservation,
  AgentSessionWorkerSummary,
  AgentSessionWorkerToolCall,
  BaseMergeResult
} from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE, isNetworkErrorMessage } from '../../utils/format';

type UnknownRecord = Record<string, unknown>;

export type WorkerStatusTone = 'active' | 'waiting' | 'done' | 'failed' | 'muted';
export type AcceptResultTone = 'success' | 'warning' | 'error';

const ACTIVE_STATUSES = new Set(['queued', 'starting', 'running']);
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped', 'superseded']);
const STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
  superseded: '已被替代',
  pending: '待派发'
};
const STATUS_TONES: Record<string, WorkerStatusTone> = {
  queued: 'waiting',
  pending: 'waiting',
  starting: 'active',
  running: 'active',
  completed: 'done',
  failed: 'failed',
  stopped: 'muted',
  superseded: 'muted'
};
const GATE_KIND_LABELS: Record<string, string> = {
  question: '提问',
  approval: '审批',
  push: '推送确认'
};
const BASE_MERGE_MESSAGES: Record<string, string> = {
  worktree_dirty: 'Worker 工作区有未提交改动',
  merge_conflict: '合入 base 分支发生冲突，请到任务板处理或手动合并',
  base_mismatch: 'Worker 基于的分支与当前 base 不一致',
  folder_not_git: '当前工作区不是 Git 仓库'
};
const WORKER_ERROR_MESSAGES: Record<string, string> = {
  concurrency_limit: '当前并发已满，请等待运行中的 Worker 完成后再试',
  provider_not_configured: 'Provider 尚未配置，请先完成 Provider 配置',
  worker_start_failed: 'Worker 启动失败，请检查 Agent 与工作区配置后重试',
  worker_not_found: 'Worker 不存在或不属于当前会话',
  session_archived: '当前会话已归档，请先恢复会话后再操作'
};

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

function asText(value: unknown, trim = true): string {
  if (typeof value === 'string') return trim ? value.trim() : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return '';
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const text = asText(value);
    if (text) return text;
  }
  return '';
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function nonNegativeNumber(value: unknown, fallback = 0): number {
  const parsed = finiteNumber(value);
  return parsed === null ? fallback : Math.max(0, Math.trunc(parsed));
}

function optionalNonNegativeNumber(value: unknown): number | undefined {
  const parsed = finiteNumber(value);
  if (parsed === null || parsed < 0) return undefined;
  return Math.trunc(parsed);
}

function optionalCursor(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = finiteNumber(value);
  if (parsed === null || parsed < 0) return null;
  return Math.trunc(parsed);
}

function asBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return null;
}

function toStringArray(value: unknown): string[] {
  const rows = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const text = asText(row);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function compactText(value: string, maxChars = 160): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  const chars = Array.from(singleLine);
  if (chars.length <= maxChars) return singleLine;
  return `${chars.slice(0, maxChars).join('')}…`;
}

function truncateText(value: string, maxChars: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  return `${chars.slice(0, maxChars).join('')}…`;
}

function safeJsonStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  const ancestors = new Set<object>();
  try {
    const result = JSON.stringify(value, (_key, item: unknown) => {
      if (!item || typeof item !== 'object') return item;
      if (ancestors.has(item)) return '[循环引用]';
      ancestors.add(item);
      return item;
    });
    return result ?? '';
  } catch {
    try {
      return String(value);
    } catch {
      return '';
    }
  }
}

function truncateJsonFields(value: unknown, maxChars: number): unknown {
  const ancestors = new Set<object>();

  function visit(item: unknown, depth: number): unknown {
    if (typeof item === 'string') return truncateText(item, maxChars);
    if (item === null || item === undefined) return item;
    if (typeof item !== 'object') return item;
    if (ancestors.has(item)) return '[循环引用]';
    if (depth >= 8) return '[层级过深]';

    ancestors.add(item);
    try {
      if (Array.isArray(item)) {
        return item.map((entry) => visit(entry, depth + 1));
      }
      const out: UnknownRecord = {};
      for (const [key, entry] of Object.entries(item as UnknownRecord)) {
        out[key] = visit(entry, depth + 1);
      }
      return out;
    } finally {
      ancestors.delete(item);
    }
  }

  return visit(value, 0);
}

export function summarizeToolInput(input: unknown): string {
  if (input === null || input === undefined || input === '') return '';
  if (typeof input === 'string') return compactText(truncateText(input.trim(), 100), 100);
  if (typeof input !== 'object') return compactText(truncateText(asText(input), 100), 100);
  const truncated = truncateJsonFields(input, 100);
  return compactText(safeJsonStringify(truncated), 400);
}

function normalizeGate(value: unknown): AgentSessionWorkerGate | null {
  if (!isRecord(value)) return null;
  const id = asText(value.id);
  if (!id) return null;
  return {
    ...value,
    id,
    kind: firstText(value.kind, 'question'),
    question: asText(value.question, false),
    options: toStringArray(value.options),
    status: firstText(value.status, 'open'),
    taskId: asText(value.taskId),
    dispatchId: firstText(value.dispatchId) || undefined,
    agentName: firstText(value.agentName) || undefined,
    createdAt: firstText(value.createdAt) || undefined,
    resolvedAt: firstText(value.resolvedAt) || undefined,
    resolution: firstText(value.resolution, false) || undefined
  };
}

function normalizeGates(value: unknown): AgentSessionWorkerGate[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => normalizeGate(entry))
    .filter((entry): entry is AgentSessionWorkerGate => entry !== null);
}

function normalizeToolCall(value: unknown): AgentSessionWorkerToolCall | null {
  if (!isRecord(value)) return null;
  return {
    ...value,
    id: firstText(value.id) || undefined,
    tool: firstText(value.tool, 'tool'),
    args: value.args,
    result: asText(value.result, false),
    ok: asBoolean(value.ok) ?? true,
    at: firstText(value.at) || undefined
  };
}

function normalizeToolCalls(value: unknown): AgentSessionWorkerToolCall[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => normalizeToolCall(entry))
    .filter((entry): entry is AgentSessionWorkerToolCall => entry !== null);
}

function normalizeWorkerEvent(value: unknown): AgentSessionWorkerEvent | null {
  if (typeof value === 'string') {
    return { kind: 'text', text: value };
  }
  if (!isRecord(value)) return null;

  const rawTool = asText(value.tool);
  const kind = firstText(value.kind, rawTool ? 'tool' : 'text');
  const rawOutput = value.output;
  const output = typeof rawOutput === 'string' ? rawOutput : safeJsonStringify(rawOutput);
  const input = value.input !== undefined ? value.input : value.args;
  const ok = asBoolean(value.ok);

  return {
    ...value,
    kind,
    tool: rawTool || undefined,
    text: value.text === undefined ? undefined : asText(value.text, false),
    input,
    output: output || undefined,
    ok: ok === null ? undefined : ok,
    at: firstText(value.at) || undefined
  };
}

function normalizeEvents(value: unknown): AgentSessionWorkerEvent[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => normalizeWorkerEvent(entry))
    .filter((entry): entry is AgentSessionWorkerEvent => entry !== null);
}

function normalizeLiveness(value: unknown): AgentSessionWorkerLiveness {
  return isRecord(value) ? { ...value } : {};
}

function normalizeObservation(value: unknown): AgentSessionWorkerObservation {
  if (!isRecord(value)) return {};
  const normalized: AgentSessionWorkerObservation = {
    ...value,
    waitingOnHuman: asBoolean(value.waitingOnHuman) ?? undefined,
    source: firstText(value.source) || undefined,
    reason: asText(value.reason, false) || undefined,
    gateId: firstText(value.gateId) || undefined,
    kind: firstText(value.kind) || undefined,
    agentName: firstText(value.agentName) || undefined
  };
  for (const key of Object.keys(normalized)) {
    if (normalized[key] === undefined) delete normalized[key];
  }
  return normalized;
}

function hasRecordValues(value: UnknownRecord): boolean {
  return Object.values(value).some((entry) => entry !== undefined);
}

export function normalizeWorkerEventsResponse(
  value: unknown
): AgentSessionWorkerEventsResponse | null {
  if (!isRecord(value)) return null;
  const events = normalizeEvents(value.events);
  const cursor = nonNegativeNumber(value.cursor, 0);
  const total = nonNegativeNumber(value.total, events.length);
  return {
    ...value,
    ok: asBoolean(value.ok) ?? undefined,
    dispatchId: asText(value.dispatchId),
    runId: asText(value.runId),
    taskId: asText(value.taskId),
    events,
    cursor,
    nextCursor: optionalCursor(value.nextCursor),
    total,
    liveness: normalizeLiveness(value.liveness),
    observation: normalizeObservation(value.observation)
  };
}

function normalizeWorkerSummary(
  rawWorker: unknown,
  rawResponse: UnknownRecord,
  rawDetail: UnknownRecord,
  dispatch: UnknownRecord,
  codeRun: UnknownRecord | null,
  liveness: AgentSessionWorkerLiveness,
  observation: AgentSessionWorkerObservation
): AgentSessionWorkerSummary {
  const worker = asRecord(rawWorker);
  const rawGates = worker.gates !== undefined ? worker.gates : rawResponse.gates;
  const gates = normalizeGates(rawGates);
  const openGateCount = gates.filter((gate) => gate.status === 'open').length;
  const toolCalls = normalizeToolCalls(worker.toolCalls);
  const changedFiles = toStringArray(worker.changedFiles);
  const dispatchId = firstText(
    worker.dispatchId,
    rawResponse.dispatchId,
    dispatch.id,
    rawResponse.worker && asRecord(rawResponse.worker).dispatchId
  );
  const runId = firstText(worker.runId, rawResponse.runId, dispatch.runId);
  const taskId = firstText(worker.taskId, rawResponse.taskId, dispatch.taskId);
  const outputTail = firstText(worker.outputTail, rawDetail.outputTail, dispatch.outputTail);
  const waitingOnHuman =
    asBoolean(worker.waitingOnHuman) ??
    observation.waitingOnHuman ??
    (openGateCount > 0 || asBoolean(dispatch.gateOpen) === true);
  const gateFlag =
    asBoolean(worker.gateOpen) ?? (openGateCount > 0 || asBoolean(dispatch.gateOpen) === true);
  const model = firstText(worker.model, dispatch.model);
  const attempt = nonNegativeNumber(worker.attempt, nonNegativeNumber(dispatch.attempt, 0));
  const queuePosition = optionalNonNegativeNumber(worker.queuePosition);
  const queueReason = firstText(worker.queueReason);

  return {
    ...worker,
    dispatchId,
    runId,
    runObjective: asText(worker.runObjective, false),
    taskId,
    title: asText(worker.title, false),
    specPreview: asText(worker.specPreview, false),
    agentName: firstText(worker.agentName, dispatch.agentName),
    status: firstText(worker.status, dispatch.status, 'pending'),
    taskStatus: firstText(worker.taskStatus, dispatch.taskStatus, 'pending'),
    attempt,
    createdAt: firstText(worker.createdAt, dispatch.createdAt),
    startedAt: firstText(worker.startedAt, dispatch.startedAt) || undefined,
    endedAt: firstText(worker.endedAt, dispatch.endedAt) || undefined,
    elapsedMs: nonNegativeNumber(worker.elapsedMs, 0),
    liveness:
      Object.keys(normalizeLiveness(worker.liveness)).length > 0
        ? normalizeLiveness(worker.liveness)
        : liveness,
    waitingOnHuman,
    gateOpen: gateFlag,
    openGateCount: optionalNonNegativeNumber(worker.openGateCount) ?? openGateCount,
    gates,
    toolCount: optionalNonNegativeNumber(worker.toolCount) ?? toolCalls.length,
    toolCalls,
    outputTail,
    diffStat: firstText(worker.diffStat, dispatch.diffStat),
    changedFiles,
    tests: firstText(worker.tests, dispatch.tests),
    error: firstText(worker.error, dispatch.error),
    failedStage: firstText(worker.failedStage, dispatch.failedStage),
    codeRunId: firstText(worker.codeRunId, dispatch.codeRunId, codeRun?.id),
    retryOf: firstText(worker.retryOf, dispatch.retryOf),
    circuitBroken: asBoolean(worker.circuitBroken) ?? false,
    released: asBoolean(worker.released) ?? asBoolean(dispatch.released) ?? false,
    releaseState: firstText(worker.releaseState, dispatch.releaseState),
    reviewReady: asBoolean(worker.reviewReady) ?? false,
    permissionMode: firstText(worker.permissionMode, dispatch.permissionMode),
    model,
    effort: firstText(worker.effort, dispatch.effort),
    baseBranch: firstText(worker.baseBranch, dispatch.baseBranch),
    queuePosition,
    queueReason
  };
}

export function normalizeWorkerDetailResponse(
  value: unknown
): AgentSessionWorkerDetailResponse | null {
  if (!isRecord(value)) return null;
  const normalizedEvents = normalizeWorkerEventsResponse(value);
  if (!normalizedEvents) return null;

  const rawDetail = asRecord(value.detail);
  const rawDispatch = asRecord(rawDetail.dispatch);
  const rawCodeRun = asRecord(rawDetail.codeRun);
  const codeRun = Object.keys(rawCodeRun).length > 0 ? rawCodeRun : null;
  const detailLiveness = normalizeLiveness(rawDetail.liveness);
  const liveness = hasRecordValues(normalizedEvents.liveness)
    ? normalizedEvents.liveness
    : detailLiveness;
  const detailObservation = normalizeObservation(rawDetail.observation);
  const observation = hasRecordValues(normalizedEvents.observation)
    ? normalizedEvents.observation
    : detailObservation;
  const files = toStringArray(rawDetail.files);
  const detail: AgentSessionWorkerDetail = {
    dispatch: rawDispatch,
    codeRun,
    outputTail: asText(rawDetail.outputTail, false),
    resource: asRecord(rawDetail.resource),
    helpers: Array.isArray(rawDetail.helpers) ? rawDetail.helpers : [],
    liveness,
    observation,
    files
  };
  const worker = normalizeWorkerSummary(
    value.worker,
    value,
    rawDetail,
    rawDispatch,
    codeRun,
    liveness,
    observation
  );

  return {
    ...normalizedEvents,
    worker,
    detail,
    liveness,
    observation
  };
}

export function isWorkerToolEvent(event: AgentSessionWorkerEvent): boolean {
  const kind = firstText(event.kind)
    .toLowerCase()
    .replace(/[\s./-]+/g, '_');
  return (
    Boolean(firstText(event.tool)) ||
    kind === 'tool' ||
    kind === 'tool_call' ||
    kind === 'tool_use' ||
    kind === 'tool_result' ||
    kind === 'worker_tool' ||
    kind.startsWith('tool_')
  );
}

export function eventKindLabel(kind?: string | null): string {
  const normalized = firstText(kind).toLowerCase();
  const labels: Record<string, string> = {
    text: '文本',
    thinking: '思考',
    reasoning: '思考',
    tool: '工具',
    tool_call: '工具',
    tool_use: '工具',
    tool_result: '工具',
    error: '错误',
    meta: '元信息',
    status: '状态',
    result: '结果'
  };
  return labels[normalized] || firstText(kind) || '事件';
}

export function toolEventTitle(event: AgentSessionWorkerEvent): string {
  return firstText(event.tool, '工具调用');
}

export function eventTextSummary(event: AgentSessionWorkerEvent): string {
  const kind = firstText(event.kind, isWorkerToolEvent(event) ? 'tool' : 'text').toLowerCase();
  const text = asText(event.text, false).trim();
  const output = asText(event.output, false).trim();
  const input = event.input !== undefined ? event.input : event.args;

  if (kind === 'thinking' || kind === 'reasoning') {
    return text ? `思考：${text}` : '思考：暂无内容';
  }
  if (isWorkerToolEvent(event) || kind === 'tool' || kind.startsWith('tool_')) {
    const title = toolEventTitle(event);
    const inputSummary = summarizeToolInput(input);
    if (inputSummary) return `${title}：${inputSummary}`;
    if (output) return `${title}：${compactText(output, 160)}`;
    return title;
  }
  if (kind === 'error') {
    return `错误：${text || output || '未知错误'}`;
  }
  if (kind === 'meta') {
    return `元信息：${text || output || '无'}`;
  }
  if (kind === 'status') {
    return `状态：${text || output || '未知'}`;
  }
  if (text) return text;
  if (output) return output;
  const fallbackInput = summarizeToolInput(input);
  if (fallbackInput) return fallbackInput;
  return firstText(event.kind) ? `${eventKindLabel(event.kind)}：暂无内容` : '暂无内容';
}

function eventSearchText(event: AgentSessionWorkerEvent): string {
  const record = event as AgentSessionWorkerEvent & UnknownRecord;
  return [
    asText(event.kind, false),
    asText(event.text, false),
    asText(event.tool, false),
    asText(event.output, false),
    safeJsonStringify(record.input),
    safeJsonStringify(record.args),
    eventTextSummary(event)
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

export function filterWorkerEvents(
  events: AgentSessionWorkerEvent[],
  query: string
): AgentSessionWorkerEvent[] {
  const rows = Array.isArray(events) ? events : [];
  const needle = asText(query).toLowerCase();
  if (!needle) return rows;
  return rows.filter((event) => eventSearchText(event).includes(needle));
}

function stableEventKey(event: AgentSessionWorkerEvent): string {
  const record = event as AgentSessionWorkerEvent & UnknownRecord;
  const explicitId = firstText(record.id, record.eventId, record.cursor, record.seq);
  if (explicitId) return `id:${explicitId}`;
  return `content:${safeJsonStringify(event)}`;
}

export function mergeWorkerEvents(
  previous: AgentSessionWorkerEvent[],
  incoming: AgentSessionWorkerEvent[]
): AgentSessionWorkerEvent[] {
  const base = Array.isArray(previous) ? previous : [];
  const next = Array.isArray(incoming) ? incoming : [];
  if (next.length === 0) return base.slice();

  const seen = new Set<string>();
  const merged: AgentSessionWorkerEvent[] = [];
  for (const event of [...base, ...next]) {
    const key = stableEventKey(event);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(event);
  }
  return merged;
}

function normalizedWorkerStatus(worker: AgentSessionWorkerSummary | null | undefined): string {
  return firstText(worker?.status).toLowerCase();
}

export function canStop(worker: AgentSessionWorkerSummary | null | undefined): boolean {
  return ACTIVE_STATUSES.has(normalizedWorkerStatus(worker));
}

export function canRetry(worker: AgentSessionWorkerSummary | null | undefined): boolean {
  if (!worker) return false;
  const taskStatus = firstText(worker.taskStatus).toLowerCase();
  return Boolean(
    TERMINAL_STATUSES.has(normalizedWorkerStatus(worker)) &&
    !asBoolean(worker.released) &&
    taskStatus !== 'done'
  );
}

export function canRelease(worker: AgentSessionWorkerSummary | null | undefined): boolean {
  if (!worker) return false;
  const status = normalizedWorkerStatus(worker);
  const abandoned = asBoolean(
    (worker as AgentSessionWorkerSummary & { abandoned?: unknown }).abandoned
  );
  return (
    TERMINAL_STATUSES.has(status) &&
    firstText(worker.liveness?.state).toLowerCase() === 'exited' &&
    !asBoolean(worker.released) &&
    !abandoned
  );
}

export function canFollowUp(
  worker: AgentSessionWorkerSummary | null | undefined,
  text: string
): boolean {
  return Boolean(worker && firstText(worker.dispatchId) && asText(text));
}

export function followupMode(
  worker: AgentSessionWorkerSummary | null | undefined
): 'interrupt' | 'immediate' {
  return normalizedWorkerStatus(worker) === 'running' ? 'interrupt' : 'immediate';
}

export function gateKindLabel(kind?: string | null): string {
  return GATE_KIND_LABELS[firstText(kind).toLowerCase()] || '确认';
}

export function workerStatusLabel(status?: string | null): string {
  const normalized = firstText(status).toLowerCase();
  return STATUS_LABELS[normalized] || firstText(status) || '未知';
}

export function workerStatusTone(status?: string | null): WorkerStatusTone {
  const normalized = firstText(status).toLowerCase();
  return STATUS_TONES[normalized] || 'muted';
}

export function formatWorkerDuration(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return '0 秒';
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes} 分 ${seconds} 秒` : `${totalMinutes} 分钟`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

function mappedFailureMessage(code: string): string {
  return BASE_MERGE_MESSAGES[code] || '';
}

function mergeFailureDetail(
  baseMerge: BaseMergeResult | undefined,
  result: AcceptTaskResult
): { code: string; message: string } {
  const candidates = [
    baseMerge?.code,
    baseMerge?.reason,
    baseMerge?.error,
    result.code,
    result.error
  ];
  for (const candidate of candidates) {
    const raw = asText(candidate);
    if (!raw) continue;
    const known = mappedFailureMessage(raw.toLowerCase());
    if (known) return { code: raw.toLowerCase(), message: known };
  }
  const code = firstText(baseMerge?.code, result.code);
  const message = firstText(baseMerge?.error, baseMerge?.reason, result.error);
  return { code, message };
}

export function describeAcceptResult(result: AcceptTaskResult | null | undefined): {
  tone: AcceptResultTone;
  message: string;
} {
  if (!result || typeof result !== 'object') {
    return { tone: 'warning', message: '验收已提交，未能自动合入 base 分支' };
  }

  const mergeCommit = firstText(result.mergeCommit, result.baseMerge?.mergeCommit);
  if (result.mergedToBase === true) {
    const shortHash = mergeCommit ? mergeCommit.slice(0, 7) : '';
    return {
      tone: 'success',
      message: shortHash ? `已合入 base 分支（${shortHash}）` : '已合入 base 分支'
    };
  }

  const baseMerge = result.baseMerge;
  const baseMergeFailed =
    baseMerge &&
    (baseMerge.ok === false ||
      Boolean(firstText(baseMerge.error, baseMerge.code, baseMerge.reason)) ||
      baseMerge.skipped === true);
  if (result.mergedToBase === false || baseMergeFailed) {
    const detail = mergeFailureDetail(baseMerge, result);
    const reason =
      detail.message || (detail.code ? `未合入原因：${detail.code}` : '未能自动合入 base 分支');
    const message =
      detail.code && detail.message
        ? `验收已提交，但未合入 base 分支：${detail.message}（${detail.code}）`
        : `验收已提交，但未合入 base 分支：${reason}`;
    return { tone: 'warning', message };
  }

  if (firstText(result.code, result.error)) {
    const detail = mergeFailureDetail(baseMerge, result);
    const message =
      detail.message || (detail.code ? `验收失败：${detail.code}` : '验收失败，请重试');
    return { tone: 'error', message };
  }

  return { tone: 'warning', message: '验收已提交，未能自动合入 base 分支' };
}

function normalizeErrorInput(errorOrResponse: unknown): {
  message: string;
  code: string;
  status: number | null;
} {
  const rawText = typeof errorOrResponse === 'string' ? errorOrResponse : '';
  const record = asRecord(errorOrResponse);
  const payload = asRecord(record.payload);
  const message = firstText(record.message, record.error, payload.error, payload.message, rawText);
  const code = firstText(record.code, payload.code);
  const status = finiteNumber(record.status ?? payload.status);
  return { message, code, status };
}

function findKnownCode(normalized: { message: string; code: string }): string {
  const direct = normalized.code.toLowerCase();
  if (WORKER_ERROR_MESSAGES[direct]) return direct;
  const haystack = normalized.message.toLowerCase();
  for (const code of Object.keys(WORKER_ERROR_MESSAGES)) {
    if (haystack.includes(code)) return code;
  }
  return '';
}

export function describeWorkerError(
  errorOrResponse: unknown,
  fallback = '操作失败，请重试'
): string {
  if (errorOrResponse === null || errorOrResponse === undefined) return fallback;
  const normalized = normalizeErrorInput(errorOrResponse);
  const message = normalized.message;
  if (isNetworkErrorMessage(message)) return NETWORK_UNREACHABLE_MESSAGE;
  const knownCode = findKnownCode(normalized);
  if (knownCode) return WORKER_ERROR_MESSAGES[knownCode];

  if (/[\u4e00-\u9fff]/.test(message)) return message;

  const status = normalized.status;
  if (status === 400) return '请求参数有误，请检查后重试';
  if (status === 401 || status === 403) return '当前操作没有权限，请确认会话状态后重试';
  if (status === 404) return '请求的资源不存在或已被移除';
  if (status === 409) return '当前状态发生冲突，请刷新后重试';
  if (status === 429) return '操作过于频繁，请稍后重试';
  if (status !== null && status >= 500) return '服务暂时不可用，请稍后重试';
  return fallback;
}

export function formatLogForCopy(events: AgentSessionWorkerEvent[]): string {
  const rows = Array.isArray(events) ? events : [];
  return rows
    .map((event) => {
      const kind = firstText(event.kind, isWorkerToolEvent(event) ? 'tool' : 'text');
      const summary = eventTextSummary(event);
      const output = asText(event.output, false).trim();
      if (isWorkerToolEvent(event) && output) {
        const outputAlreadyIncluded =
          output.length > 0 && summary.includes(compactText(output, Math.min(output.length, 160)));
        return `[${kind}] ${summary}${outputAlreadyIncluded ? '' : `\n输出：\n${output}`}`;
      }
      return `[${kind}] ${summary}`;
    })
    .join('\n');
}
