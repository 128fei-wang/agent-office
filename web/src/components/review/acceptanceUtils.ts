import type { Dispatch, Message, Task, Transcript } from '../../api/types';
import { redactSensitiveText } from '../stream/workerDetails';

const REVIEW_TASK_STATUSES = new Set(['review', 'in_review', 'awaiting_review']);
const EXCLUDED_TASK_STATUSES = new Set([
  'done',
  'completed',
  'accepted',
  'failed',
  'error',
  'cancelled',
  'canceled',
  'removed',
  'archived',
  'superseded'
]);
const COMPLETED_DISPATCH_STATUS = 'completed';
const REVIEW_MESSAGE_PATTERN =
  /(?:^|[_\s-])(review|reviewer|comment|feedback|note|objection|disagreement|changes?[_\s-]?requested|change[_\s-]?request)(?:$|[_\s-])|审阅|评论|分歧/i;

export interface AcceptanceBaseMerge {
  ok?: boolean;
  code?: string;
  error?: string;
  reason?: string;
  branch?: string;
  mergeCommit?: string;
  status?: number;
  skipped?: boolean;
  already?: boolean;
  rebased?: boolean;
  [key: string]: unknown;
}

export interface AcceptanceResult {
  ok?: boolean;
  task?: Task;
  taskId?: string;
  dispatchId?: string;
  mergedToBase?: boolean;
  mergeCommit?: string;
  baseMerge?: AcceptanceBaseMerge | null;
  error?: string;
  code?: string;
  [key: string]: unknown;
}

export interface AcceptanceTarget {
  taskId?: string;
  dispatchId?: string;
}

export interface ChangeStats {
  files: number | null;
  additions: number | null;
  deletions: number | null;
}

export interface AcceptanceCandidate {
  dispatchId: string;
  agentName: string;
  workspace: string;
  branch: string;
  diffStat: string;
  tests: string;
  testsSummary: string;
  changeStats: ChangeStats;
  completedAt: string;
  durationMs: number | null;
  durationLabel: string;
  outcome: string;
}

export interface PendingAcceptanceItem {
  taskId: string;
  title: string;
  status: string;
  dispatchId: string;
  agentName: string;
  workspace: string;
  branch: string;
  diffStat: string;
  tests: string;
  testsSummary: string;
  changeStats: ChangeStats;
  completedAt: string;
  durationMs: number | null;
  durationLabel: string;
  reviewCommentCount: number;
  candidates: AcceptanceCandidate[];
  disagreementFields: DivergenceField[];
  hasDisagreement: boolean;
  order: number;
  sortTime: number;
}

export type DivergenceField = 'branch' | 'diffStat' | 'tests' | 'outcome';
export type AcceptanceResultKind = 'merged' | 'not-merged' | 'failed';
export type AcceptanceResultTone = 'success' | 'warning' | 'danger';

export interface AcceptanceResultView {
  kind: AcceptanceResultKind;
  tone: AcceptanceResultTone;
  headline: string;
  reason: string;
  advice: string;
  detail: string;
  code: string;
  branch: string;
  commit: string;
  shortCommit: string;
  taskId: string;
  dispatchId: string;
  retryable: boolean;
}

export interface BaseMergeReason {
  code: string;
  reason: string;
  advice: string;
}

interface DispatchEntry {
  dispatch: Dispatch;
  order: number;
}

const BASE_MERGE_REASONS: Record<string, Omit<BaseMergeReason, 'code'>> = {
  worktree_dirty: {
    reason: '工作区有未提交改动',
    advice: '请提交或清理改动后重试验收。'
  },
  merge_conflict: {
    reason: '无法干净合入/有冲突',
    advice: '请手动解决冲突后重试，或切换到合适分支。'
  },
  base_mismatch: {
    reason: '基线分支已变化',
    advice: '请切换到合适分支，或基于当前基线重新运行后重试。'
  },
  folder_not_git: {
    reason: '文件夹项目无需合入',
    advice: '文件夹项目已原地完成验收，无需执行 Git 合入。'
  }
};

const GENERIC_MERGE_ADVICE = '请提交或清理改动、手动解决冲突后重试，或切换到合适分支。';

const ACCEPTANCE_FAILURE_REASONS: Record<string, string> = {
  gate_open: '任务仍有未处理的审批，请先完成审批后再验收',
  no_completed_dispatch: '没有可验收的已完成 Worker',
  task_done: '任务已验收，无需重复操作',
  task_not_ready: '任务当前状态不可验收，请刷新后重试',
  not_found: '未找到该任务，可能已被移除',
  worktree_missing: '工作区已不存在，无法验收合并',
  bad_run: '缺少有效的工作区或提交信息，无法验收',
  bad_workspace: '项目目录不存在，无法验收合并',
  workspace_not_found: '未找到项目工作区，无法验收合并',
  permission_escalation: '当前权限不足，无法验收',
  timeout: '请求超时，请检查服务状态后重试',
  merge_failed: '验收已记录，但无法合入基线分支',
  git_failed: 'Git 操作失败，请检查项目状态后重试',
  git_add_failed: '暂存变更失败，请检查工作区状态后重试',
  git_commit_failed: '创建提交失败，请检查工作区状态后重试',
  not_on_branch: '项目当前不在有效分支上，请切换分支后重试',
  run_not_committed: 'Worker 结果尚未提交，暂时无法验收合入'
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function normalize(value: unknown): string {
  return asText(value).toLowerCase();
}

function redactedText(value: unknown): string {
  return redactSensitiveText(asText(value)).trim();
}

function redactedMultiline(value: unknown): string {
  return redactSensitiveText(asText(value)).trim();
}

function compactRedacted(value: unknown): string {
  return redactedText(value).replace(/\s+/g, ' ').trim();
}

function asNonNegativeInt(value: unknown): number | null {
  const raw =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(raw) || raw < 0) return null;
  return Math.floor(raw);
}

function asBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value !== 0;
  }
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return null;
}

function parseTimestamp(value: unknown): number | null {
  const raw = asText(value);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function validTimestamp(value: unknown): string {
  return parseTimestamp(value) === null ? '' : asText(value);
}

function firstTimestamp(...values: unknown[]): string {
  for (const value of values) {
    const normalized = validTimestamp(value);
    if (normalized) return normalized;
  }
  return '';
}

function firstInt(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = asNonNegativeInt(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const normalized = asText(value);
    if (normalized) return normalized;
  }
  return '';
}

function emptyChangeStats(): ChangeStats {
  return { files: null, additions: null, deletions: null };
}

function dispatchStatus(dispatch: Dispatch): string {
  return normalize(dispatch.status);
}

function isRemovedDispatch(dispatch: Dispatch): boolean {
  return asBoolean(dispatch.removed) === true || asBoolean(dispatch.archived) === true;
}

function isRemovedTask(task: Task): boolean {
  return (
    asBoolean(task.removed) === true ||
    asBoolean(task.archived) === true ||
    Boolean(asText(task.removedAt))
  );
}

function isExcludedTask(task: Task): boolean {
  if (isRemovedTask(task)) return true;
  return EXCLUDED_TASK_STATUSES.has(normalize(task.status));
}

function hasAcceptanceDecision(task: Task): boolean {
  return (
    Boolean(asText(task.winnerDispatchId)) ||
    asBoolean(task.accepted) === true ||
    Boolean(asText(task.acceptedAt))
  );
}

function orderedTaskDispatches(
  task: Task,
  rootDispatches: readonly Dispatch[] | null | undefined
): DispatchEntry[] {
  const rows = new Map<string, DispatchEntry>();
  const embedded = Array.isArray(task.dispatches) ? task.dispatches : [];
  embedded.forEach((raw, index) => {
    const record = asRecord(raw);
    if (!record) return;
    const dispatch = record as unknown as Dispatch;
    const id = asText(dispatch.id);
    if (!id) return;
    rows.set(id, { dispatch, order: index });
  });

  const listedIds = new Set(
    Array.isArray(task.dispatchIds) ? task.dispatchIds.map((id) => asText(id)).filter(Boolean) : []
  );
  const rootOffset = 1000;
  (Array.isArray(rootDispatches) ? rootDispatches : []).forEach((raw, index) => {
    const record = asRecord(raw);
    if (!record) return;
    const dispatch = record as unknown as Dispatch;
    const id = asText(dispatch.id);
    if (!id) return;
    const dispatchTaskId = asText(dispatch.taskId);
    const belongs = dispatchTaskId ? dispatchTaskId === asText(task.id) : listedIds.has(id);
    if (!belongs) return;
    rows.set(id, { dispatch, order: rootOffset + index });
  });

  return Array.from(rows.values());
}

function parseDiffStat(diffStat: string): ChangeStats {
  const filesMatch = diffStat.match(/\b(\d+)\s+files?\s+changed\b/i);
  const additionsMatch =
    diffStat.match(/\b(\d+)\s+insertions?\(\+\)/i) || diffStat.match(/(?:^|[\s,])\+(\d+)\b/);
  const deletionsMatch =
    diffStat.match(/\b(\d+)\s+deletions?\(-\)/i) || diffStat.match(/(?:^|[\s,])-(\d+)\b/);
  return {
    files: filesMatch ? asNonNegativeInt(filesMatch[1]) : null,
    additions: additionsMatch ? asNonNegativeInt(additionsMatch[1]) : null,
    deletions: deletionsMatch ? asNonNegativeInt(deletionsMatch[1]) : null
  };
}

export function parseChangeStats(dispatch: Dispatch | null | undefined): ChangeStats {
  if (!dispatch) return emptyChangeStats();
  const record = asRecord(dispatch);
  if (!record) return emptyChangeStats();
  const changedFilesValue = record.changedFiles ?? record.filesChanged;
  const arrayFiles = Array.isArray(changedFilesValue)
    ? changedFilesValue.length
    : Array.isArray(record.files)
      ? record.files.length
      : null;
  const explicitFiles = firstInt(
    record.filesChanged,
    record.fileCount,
    record.filesCount,
    arrayFiles,
    Array.isArray(record.files) ? null : record.files
  );
  const explicitAdditions = firstInt(
    record.additions,
    record.insertions,
    record.linesAdded,
    record.added
  );
  const explicitDeletions = firstInt(
    record.deletions,
    record.removals,
    record.linesDeleted,
    record.deleted
  );
  const parsed = parseDiffStat(asText(record.diffStat));
  return {
    files: explicitFiles ?? parsed.files,
    additions: explicitAdditions ?? parsed.additions,
    deletions: explicitDeletions ?? parsed.deletions
  };
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  const totalSeconds = Math.floor(ms / 1000);
  if (ms > 0 && totalSeconds === 0) return '不到 1 秒';
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  if (totalMinutes > 0) {
    return seconds > 0 ? `${totalMinutes} 分 ${seconds} 秒` : `${totalMinutes} 分钟`;
  }
  return `${seconds} 秒`;
}

export function deriveDurationMs(dispatch?: Dispatch | null, task?: Task | null): number | null {
  if (dispatch) {
    const explicit = asNonNegativeInt(dispatch.durationMs);
    if (explicit !== null) return explicit;
    const start = parseTimestamp(dispatch.startedAt);
    const end = parseTimestamp(
      firstTimestamp(dispatch.endedAt, dispatch.completedAt, dispatch.finishedAt)
    );
    if (start !== null && end !== null && end >= start) return end - start;
  }
  if (task) {
    const start = parseTimestamp(task.startedAt);
    const end = parseTimestamp(firstTimestamp(task.completedAt, task.finishedAt, task.endedAt));
    if (start !== null && end !== null && end >= start) return end - start;
  }
  return null;
}

export function summarizeTests(value: unknown): string {
  const lines = redactedMultiline(value)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const summary = lines[lines.length - 1] || '';
  return summary.length > 140 ? `${summary.slice(0, 139)}…` : summary;
}

export function countReviewMessages(
  messages: readonly Message[] | null | undefined,
  taskId: string,
  dispatchIds: readonly string[] = []
): number {
  const normalizedTaskId = asText(taskId);
  if (!normalizedTaskId || !Array.isArray(messages)) return 0;
  const linkedDispatchIds = new Set(dispatchIds.map((id) => asText(id)).filter(Boolean));
  let count = 0;
  for (const raw of messages) {
    const message = asRecord(raw);
    if (!message) continue;
    const messageTaskId = asText(message.taskId);
    const messageDispatchId = asText(message.dispatchId);
    if (messageTaskId) {
      if (messageTaskId !== normalizedTaskId) continue;
    } else if (messageDispatchId) {
      if (!linkedDispatchIds.has(messageDispatchId)) continue;
    } else {
      continue;
    }
    if (asBoolean(message.review) === true) {
      count += 1;
      continue;
    }
    const labels = [message.kind, message.type, message.role]
      .map((value) => asText(value))
      .filter(Boolean)
      .join(' ');
    if (labels && REVIEW_MESSAGE_PATTERN.test(labels)) count += 1;
  }
  return count;
}

export function analyzeCandidateDivergence(
  candidates: readonly AcceptanceCandidate[]
): DivergenceField[] {
  if (!Array.isArray(candidates) || candidates.length < 2) return [];
  const fields: DivergenceField[] = [];
  const comparable: Array<[DivergenceField, (candidate: AcceptanceCandidate) => string]> = [
    ['branch', (candidate) => candidate.branch],
    ['diffStat', (candidate) => candidate.diffStat],
    ['tests', (candidate) => candidate.tests],
    ['outcome', (candidate) => candidate.outcome]
  ];
  for (const [field, read] of comparable) {
    const values = new Set(candidates.map((candidate) => asText(read(candidate)).toLowerCase()));
    if (values.size > 1) fields.push(field);
  }
  return fields;
}

function buildCandidate(dispatch: Dispatch, fallbackWorkspace: string): AcceptanceCandidate {
  const tests = redactedMultiline(
    firstText(dispatch.tests, dispatch.testSummary, dispatch.testResult)
  );
  const completedAt = firstTimestamp(dispatch.endedAt, dispatch.completedAt, dispatch.finishedAt);
  const durationMs = deriveDurationMs(dispatch, null);
  return {
    dispatchId: asText(dispatch.id),
    agentName: compactRedacted(dispatch.agentName) || '未知 Worker',
    workspace:
      compactRedacted(firstText(dispatch.workspaceName, dispatch.workspace, dispatch.worktree)) ||
      fallbackWorkspace ||
      '—',
    branch: compactRedacted(dispatch.branch) || '—',
    diffStat: compactRedacted(dispatch.diffStat) || '—',
    tests,
    testsSummary: summarizeTests(tests),
    changeStats: parseChangeStats(dispatch),
    completedAt,
    durationMs,
    durationLabel: formatDuration(durationMs),
    outcome: compactRedacted(firstText(dispatch.outcome, dispatchStatus(dispatch)))
  };
}

function candidateSortValue(candidate: AcceptanceCandidate): number {
  return parseTimestamp(candidate.completedAt) ?? Number.NEGATIVE_INFINITY;
}

function taskCompletionTime(task: Task): string {
  return firstTimestamp(task.completedAt, task.finishedAt, task.endedAt, task.updatedAt);
}

function taskWorkspace(task: Task, transcript: Transcript | null | undefined): string {
  const runWorkspace =
    compactRedacted(firstText(transcript?.run?.workspaceName, transcript?.run?.workspace)) || '';
  return compactRedacted(firstText(task.workspaceName, task.workspace)) || runWorkspace;
}

export function buildPendingAcceptanceItems(
  transcript: Transcript | null | undefined
): PendingAcceptanceItem[] {
  if (!transcript || !Array.isArray(transcript.tasks)) return [];
  const rootDispatches = Array.isArray(transcript.dispatches) ? transcript.dispatches : [];
  const items: PendingAcceptanceItem[] = [];
  const seenTaskIds = new Set<string>();
  const runWorkspace =
    compactRedacted(firstText(transcript.run?.workspaceName, transcript.run?.workspace)) || '';

  transcript.tasks.forEach((rawTask, taskIndex) => {
    const taskRecord = asRecord(rawTask);
    if (!taskRecord) return;
    const task = taskRecord as unknown as Task;
    const taskId = asText(task.id);
    if (!taskId || seenTaskIds.has(taskId)) return;
    seenTaskIds.add(taskId);
    if (isExcludedTask(task) || hasAcceptanceDecision(task)) return;

    const dispatchEntries = orderedTaskDispatches(task, rootDispatches).sort((left, right) => {
      const leftDispatch = left.dispatch;
      const rightDispatch = right.dispatch;
      const leftEnd = parseTimestamp(
        firstTimestamp(leftDispatch.endedAt, leftDispatch.completedAt, leftDispatch.finishedAt)
      );
      const rightEnd = parseTimestamp(
        firstTimestamp(rightDispatch.endedAt, rightDispatch.completedAt, rightDispatch.finishedAt)
      );
      if (leftEnd !== rightEnd) return (rightEnd ?? -Infinity) - (leftEnd ?? -Infinity);
      return right.order - left.order;
    });

    const completedDispatches = dispatchEntries
      .map((entry) => entry.dispatch)
      .filter(
        (dispatch) =>
          dispatchStatus(dispatch) === COMPLETED_DISPATCH_STATUS && !isRemovedDispatch(dispatch)
      );
    const taskReviewStatus = REVIEW_TASK_STATUSES.has(normalize(task.status));
    if (!taskReviewStatus && completedDispatches.length === 0) return;

    const workspaceFallback = taskWorkspace(task, transcript) || runWorkspace;
    const candidates = completedDispatches
      .map((dispatch) => buildCandidate(dispatch, workspaceFallback))
      .sort((left, right) => candidateSortValue(right) - candidateSortValue(left));
    const primary = candidates[0] || null;
    const completedAt = primary?.completedAt || taskCompletionTime(task);
    const durationMs = primary?.durationMs ?? deriveDurationMs(null, task);
    const allDispatchIds = dispatchEntries.map((entry) => asText(entry.dispatch.id));
    const disagreementFields = analyzeCandidateDivergence(candidates);
    const sortAt =
      parseTimestamp(completedAt) ??
      parseTimestamp(task.updatedAt) ??
      parseTimestamp(task.createdAt);
    const stats = primary?.changeStats || emptyChangeStats();

    items.push({
      taskId,
      title: compactRedacted(task.title) || `任务 ${taskId}`,
      status: asText(task.status) || 'review',
      dispatchId: primary?.dispatchId || '',
      agentName: primary?.agentName || '未知 Worker',
      workspace: primary?.workspace || workspaceFallback || '—',
      branch: primary?.branch || '—',
      diffStat: primary?.diffStat || '—',
      tests: primary?.tests || '',
      testsSummary: primary?.testsSummary || '',
      changeStats: stats,
      completedAt,
      durationMs,
      durationLabel: formatDuration(durationMs),
      reviewCommentCount: countReviewMessages(transcript.messages, taskId, allDispatchIds),
      candidates,
      disagreementFields,
      hasDisagreement: disagreementFields.length > 0,
      order: taskIndex,
      sortTime: sortAt ?? 0
    });
  });

  return items.sort((left, right) => {
    if (left.sortTime !== right.sortTime) return right.sortTime - left.sortTime;
    return left.order - right.order;
  });
}

export function describeBaseMergeCode(code: string): BaseMergeReason {
  const normalized = asText(code);
  if (!normalized) {
    return { code: '', reason: '', advice: GENERIC_MERGE_ADVICE };
  }
  const known = BASE_MERGE_REASONS[normalized];
  if (known) {
    return { code: normalized, reason: known.reason, advice: known.advice };
  }
  return {
    code: normalized,
    reason: normalized,
    advice: GENERIC_MERGE_ADVICE
  };
}

function buildFailureView(input: {
  code: string;
  rawError: string;
  detail: string;
  taskId: string;
  dispatchId: string;
}): AcceptanceResultView {
  const code = input.code.trim();
  const raw = input.rawError.trim();
  const knownReason = ACCEPTANCE_FAILURE_REASONS[code] || BASE_MERGE_REASONS[code]?.reason || '';
  let reason = knownReason;
  if (!reason) {
    if (raw) {
      reason = /^验收失败/.test(raw) ? raw : `验收失败：${raw}`;
    } else if (code) {
      reason = `验收失败（${code}）`;
    } else {
      reason = '验收失败，请稍后重试';
    }
  }
  const detailCandidate = input.detail.trim();
  const detail =
    detailCandidate && knownReason && detailCandidate !== reason ? detailCandidate : '';
  return {
    kind: 'failed',
    tone: 'danger',
    headline: '验收失败',
    reason,
    advice: '',
    detail,
    code,
    branch: '',
    commit: '',
    shortCommit: '',
    taskId: input.taskId,
    dispatchId: input.dispatchId,
    retryable: true
  };
}

function codeFromRecord(record: Record<string, unknown> | null): string {
  if (!record) return '';
  const payload = asRecord(record.payload);
  const detail = asRecord(record.detail);
  const baseMerge = asRecord(record.baseMerge);
  return asText(firstText(record.code, payload?.code, detail?.code, baseMerge?.code));
}

function messageFromError(error: unknown): string {
  if (typeof error === 'string') return redactedText(error);
  if (error instanceof Error) return redactedText(error.message);
  const record = asRecord(error);
  return compactRedacted(firstText(record?.message, record?.error, record?.detail, record?.reason));
}

function detectFailureCode(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return '';
  const candidates = [
    ...Object.keys(ACCEPTANCE_FAILURE_REASONS),
    ...Object.keys(BASE_MERGE_REASONS)
  ];
  return (
    candidates.find(
      (code) =>
        normalized === code ||
        normalized.startsWith(`${code} `) ||
        normalized.startsWith(`${code}:`) ||
        normalized.startsWith(`${code} (`) ||
        normalized.startsWith(`${code}(`)
    ) || ''
  );
}

export function mapAcceptanceError(
  error: unknown,
  target: AcceptanceTarget = {}
): AcceptanceResultView {
  const record = asRecord(error);
  const code = codeFromRecord(record);
  const raw = messageFromError(error);
  const resolvedCode = code || detectFailureCode(raw);
  return buildFailureView({
    code: resolvedCode,
    rawError: raw,
    detail: raw,
    taskId: asText(firstText(record?.taskId, target.taskId)),
    dispatchId: asText(firstText(record?.dispatchId, target.dispatchId))
  });
}

function shortCommitHash(value: string): string {
  return compactRedacted(value).slice(0, 7);
}

function hasResultShape(record: Record<string, unknown>): boolean {
  return [
    'ok',
    'taskId',
    'dispatchId',
    'mergedToBase',
    'mergeCommit',
    'baseMerge',
    'error',
    'code'
  ].some((key) => Object.prototype.hasOwnProperty.call(record, key));
}

export function mapAcceptanceResult(
  value: unknown,
  fallbackTarget: AcceptanceTarget = {}
): AcceptanceResultView | null {
  const record = asRecord(value);
  if (!record || !hasResultShape(record)) return null;
  const baseMerge = asRecord(record.baseMerge);
  const detail = asRecord(record.detail);
  const payload = asRecord(record.payload);
  const returnedTask = asRecord(record.task);
  const taskId = asText(
    firstText(record.taskId, returnedTask?.id, baseMerge?.taskId, fallbackTarget.taskId)
  );
  const dispatchId = asText(
    firstText(
      record.dispatchId,
      returnedTask?.winnerDispatchId,
      baseMerge?.dispatchId,
      fallbackTarget.dispatchId
    )
  );
  const rawError = redactedText(
    firstText(record.error, baseMerge?.error, detail?.error, payload?.error)
  );
  const topCode = asText(firstText(record.code, detail?.code, payload?.code));
  const baseCode = asText(baseMerge?.code);
  const explicitOk = asBoolean(record.ok);
  const topLevelFailure = Boolean(rawError || topCode) && explicitOk !== true;

  if (explicitOk === false || (explicitOk === null && topLevelFailure)) {
    const code = asText(firstText(topCode, baseCode));
    return buildFailureView({
      code,
      rawError,
      detail: rawError,
      taskId,
      dispatchId
    });
  }

  const mergeCommit = compactRedacted(
    firstText(record.mergeCommit, baseMerge?.mergeCommit, detail?.mergeCommit)
  );
  const shortCommit = shortCommitHash(mergeCommit);
  const branch = compactRedacted(firstText(baseMerge?.branch, record.branch, detail?.branch));
  const mergedFlag = asBoolean(record.mergedToBase);
  const baseOk = asBoolean(baseMerge?.ok);
  const skipped = asBoolean(baseMerge?.skipped) === true;
  const merged = mergedFlag === true || (mergedFlag === null && baseOk === true && !skipped);

  if (merged) {
    const branchLabel = branch || '基线分支';
    return {
      kind: 'merged',
      tone: 'success',
      headline: `已验收并合入 ${branchLabel}（commit ${shortCommit || '未知'}）`,
      reason: '',
      advice: '',
      detail: '',
      code: '',
      branch: branchLabel,
      commit: mergeCommit,
      shortCommit,
      taskId,
      dispatchId,
      retryable: false
    };
  }

  const rawReasonCode = asText(firstText(baseCode, record.code, detail?.code));
  const reasonCode = rawReasonCode || (skipped ? 'folder_not_git' : '');
  const mergeReason = describeBaseMergeCode(reasonCode);
  const nestedError = redactedText(
    firstText(baseMerge?.error, detail?.error, payload?.error, record.error)
  );
  const reason = mergeReason.reason || nestedError || '未提供合入原因';
  const advice = mergeReason.advice || GENERIC_MERGE_ADVICE;
  return {
    kind: 'not-merged',
    tone: 'warning',
    headline: '已验收，但未合入',
    reason,
    advice,
    detail: nestedError && nestedError !== reason ? nestedError : '',
    code: reasonCode,
    branch,
    commit: mergeCommit,
    shortCommit,
    taskId,
    dispatchId,
    retryable: true
  };
}
