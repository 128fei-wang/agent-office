import type { Task, Worker } from '../../api/types';

export interface EvidenceValue {
  key: string;
  label: string;
  value: string;
  fullValue: string;
  truncated: boolean;
}

export interface StopProofEvidence {
  present: boolean;
  confirmed: boolean | null;
  headline: string;
  summary: string;
  entries: EvidenceValue[];
}

export interface ResidualResourceEntry extends Omit<EvidenceValue, 'key' | 'label'> {
  id: string;
}

export interface ResidualResources {
  entries: ResidualResourceEntry[];
  total: number;
}

export interface CircuitBrokenInfo {
  broken: boolean;
  startFailures: string;
  attempt: string;
  retryPolicy: string;
  automaticRetry: string;
  retryable: string;
}

const FAILED_STAGE_LABELS: Record<string, string> = {
  worker_start: '启动 Worker',
  setup: '环境准备',
  worktree_setup: '工作区准备',
  worktree: '创建 Worktree',
  worktree_create: '创建 Worktree',
  worktree_reuse: '复用 Worktree',
  worktree_child: '创建子 Worktree',
  base_branch: '解析基线分支',
  workspace: '打开工作区',
  project: '打开项目',
  agent_options: '解析 Worker 选项',
  readiness: '就绪检查',
  code_run: '运行 Worker',
  worker: '运行 Worker',
  agent: 'Agent 执行',
  test: '测试验证',
  tests: '测试验证',
  timeout: '执行超时',
  git_action: 'Git 操作',
  checkpoint: '生成检查点',
  remote: '远程执行',
  remote_project: '远程项目准备',
  remote_worker_start: '启动远程 Worker',
  remote_worker: '远程 Worker 执行',
  remote_worker_failed: '远程 Worker 失败',
  remote_poll: '轮询远程 Worker',
  remote_transport: '远程传输',
  remote_auth: '远程认证',
  remote_worktree_child: '创建远程子 Worktree',
  remote_worktree_setup: '远程工作区准备',
  remote_readiness: '远程就绪检查',
  remote_base_branch: '远程基线分支',
  remote_agent_options: '远程 Worker 选项',
  unknown: '未知阶段'
};

const STOP_REASON_LABELS: Record<string, string> = {
  stop_requested: '收到停止请求',
  cascade_parent_stop: '随父级级联停止',
  stop_confirmed: '停止已确认',
  remote_stop_confirmed: '远程 Worker 已确认停止',
  already_settled: '任务已结束',
  already_exited: '进程已退出',
  already_not_running: '进程未在运行',
  no_code_run: '无本地 Code Run',
  no_runner: '无本地 Runner',
  signaled: '已发送停止信号',
  stop_unknown: '停止结果未知',
  kill_failed: '停止信号发送失败',
  code_run_missing: 'Code Run 不存在'
};

const ERROR_DETAIL_LABELS: Record<string, string> = {
  code: '错误码',
  failedStage: '失败阶段',
  retryPolicy: '重试策略',
  retryable: '可重试',
  automaticRetry: '自动重试',
  detail: '详情',
  error: '错误',
  worktree: 'Worktree',
  worktreePath: 'Worktree',
  codeRunId: 'Code Run',
  runnerRunId: 'Runner',
  readinessStatus: '就绪状态',
  readinessExitCode: '就绪退出码',
  setupStatus: '准备状态',
  setupExitCode: '准备退出码',
  remoteCode: '远程错误码',
  remoteHostId: '远程主机',
  remoteJobId: '远程任务',
  hostId: '主机',
  environment: '环境'
};

const SENSITIVE_KEY_PATTERN =
  /token|secret|password|passwd|authorization|api[-_]?key|cookie|credential|private[-_]?key/i;
const ASSIGNMENT_SECRET_PATTERN =
  /\b(token|secret|password|passwd|api[_-]?key|authorization|cookie|credential)\b(\s*[:=]\s*)(?:(?:bearer|basic)\s+)?([^\s,;]+)/gi;
const BEARER_SECRET_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi;
const TOKEN_SHAPE_PATTERN = /\b(?:sk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g;

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function hasOwn(record: Record<string, unknown> | null, key: string): boolean {
  return Boolean(record && Object.prototype.hasOwnProperty.call(record, key));
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function redactSensitiveText(value: unknown): string {
  let output = String(value ?? '');
  output = output.replace(ASSIGNMENT_SECRET_PATTERN, '$1$2[已脱敏]');
  output = output.replace(BEARER_SECRET_PATTERN, '$1 [已脱敏]');
  output = output.replace(TOKEN_SHAPE_PATTERN, '[已脱敏]');
  return output;
}

function safeDisplayValue(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  if (typeof value === 'string') {
    return redactSensitiveText(value).trim();
  }
  if (Array.isArray(value)) {
    const values = value
      .slice(0, 8)
      .map((item) => safeDisplayValue(item, depth + 1))
      .filter(Boolean);
    if (!values.length) return '';
    const overflow = value.length > 8 ? ` …(+${value.length - 8})` : '';
    return `${values.join(' → ')}${overflow}`;
  }
  if (typeof value !== 'object' || depth >= 1) return '';

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !isSensitiveKey(key))
    .slice(0, 8);
  const parts: string[] = [];
  for (const [key, item] of entries) {
    const formatted = safeDisplayValue(item, depth + 1);
    if (formatted) parts.push(`${key}=${formatted}`);
  }
  return parts.join(' · ');
}

function boundedEvidenceValue(
  raw: string,
  compactLimit = 140,
  fullLimit = 1200
): { value: string; fullValue: string; truncated: boolean } {
  const cleaned = redactSensitiveText(raw).trim();
  if (!cleaned) return { value: '', fullValue: '', truncated: false };
  const fullValue = cleaned.length > fullLimit ? `${cleaned.slice(0, fullLimit)}…` : cleaned;
  const compact = fullValue.replace(/\s+/g, ' ');
  const truncated = compact.length > compactLimit;
  return {
    value: truncated ? `${compact.slice(0, compactLimit)}…` : compact,
    fullValue,
    truncated
  };
}

function booleanLabel(value: unknown): string {
  if (value === true) return '是';
  if (value === false) return '否';
  return safeDisplayValue(value);
}

function retryPolicyLabel(value: unknown): string {
  const raw = text(value);
  if (raw === 'manual_only') return '仅手动重试';
  if (raw === 'never') return '不重试';
  if (raw === 'automatic' || raw === 'auto') return '自动重试';
  return raw;
}

export function failedStageLabel(stage: unknown): string {
  const raw = text(stage);
  if (!raw) return '';
  const known = FAILED_STAGE_LABELS[raw.toLowerCase()];
  return known || raw;
}

export function stopReasonLabel(reason: unknown): string {
  const raw = text(reason);
  if (!raw) return '';
  return STOP_REASON_LABELS[raw.toLowerCase()] || raw;
}

export function resolveFailedStage(worker: Worker): string {
  const details = asRecord(worker.errorDetails);
  const remoteFailure = asRecord(worker.remoteFailure);
  return text(worker.failedStage) || text(details?.failedStage) || text(remoteFailure?.failedStage);
}

export function collectErrorDetails(value: unknown, limit = 12): EvidenceValue[] {
  const record = asRecord(value);
  if (!record) return [];
  const entries: EvidenceValue[] = [];
  for (const [key, raw] of Object.entries(record)) {
    if (isSensitiveKey(key)) continue;
    if (raw === null || raw === undefined || raw === '') continue;
    let formatted = safeDisplayValue(raw, 0);
    if (!formatted) continue;
    if (key === 'retryPolicy') formatted = retryPolicyLabel(raw);
    if (key === 'failedStage') formatted = failedStageLabel(raw);
    if (key === 'retryable' || key === 'automaticRetry') formatted = booleanLabel(raw);
    const bounded = boundedEvidenceValue(formatted, 120, 800);
    if (!bounded.value) continue;
    entries.push({
      key,
      label: ERROR_DETAIL_LABELS[key] || key,
      ...bounded
    });
    if (entries.length >= limit) break;
  }
  return entries;
}

function proofEntry(
  key: string,
  label: string,
  raw: unknown,
  options: { boolean?: boolean; compact?: number; full?: number } = {}
): EvidenceValue | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const formatted = options.boolean ? booleanLabel(raw) : safeDisplayValue(raw, 0);
  if (!formatted) return null;
  const bounded = boundedEvidenceValue(formatted, options.compact ?? 140, options.full ?? 800);
  if (!bounded.value) return null;
  return { key, label, ...bounded };
}

export function buildStopProofEvidence(
  proofValue: unknown,
  fallbackStopReason = ''
): StopProofEvidence {
  const proof = asRecord(proofValue);
  if (!proof) {
    return {
      present: false,
      confirmed: null,
      headline: '停止证明',
      summary: '',
      entries: []
    };
  }

  const confirmed = typeof proof.confirmed === 'boolean' ? proof.confirmed : null;
  const signaled = typeof proof.signaled === 'boolean' ? proof.signaled : null;
  const reason = text(proof.reason) || text(fallbackStopReason);
  const sequenceRaw =
    proof.signalSequence ??
    proof.signals ??
    (proof.signal !== undefined ? proof.signal : undefined);
  const sequence = sequenceRaw !== undefined ? safeDisplayValue(sequenceRaw, 0) : '';
  const entries: EvidenceValue[] = [];
  const add = (entry: EvidenceValue | null) => {
    if (entry) entries.push(entry);
  };

  add(proofEntry('confirmed', '已确认', proof.confirmed, { boolean: true }));
  add(proofEntry('signaled', '已发送信号', proof.signaled, { boolean: true }));
  if (sequenceRaw !== undefined) {
    add(proofEntry('signalSequence', '信号序列', sequenceRaw));
  }
  add(proofEntry('reason', '原因', proof.reason));
  add(proofEntry('groupVerifiedGone', '进程组已退出', proof.groupVerifiedGone, { boolean: true }));
  add(proofEntry('groupAlive', '进程组仍存活', proof.groupAlive, { boolean: true }));
  add(proofEntry('already_settled', '已结束', proof.already_settled, { boolean: true }));
  add(proofEntry('alreadySettled', '已结束', proof.alreadySettled, { boolean: true }));
  add(proofEntry('alreadyGone', '进程已退出', proof.alreadyGone, { boolean: true }));
  add(proofEntry('runnerStatus', 'Runner 状态', proof.runnerStatus));
  add(proofEntry('remote', '远程执行', proof.remote, { boolean: true }));
  add(proofEntry('remoteHostId', '远程主机', proof.remoteHostId));
  add(proofEntry('remoteJobId', '远程任务', proof.remoteJobId));
  add(proofEntry('code', '错误码', proof.code));
  add(proofEntry('pid', 'PID', proof.pid));
  add(proofEntry('sessionId', '会话 ID', proof.sessionId));
  add(proofEntry('mode', '停止模式', proof.mode));
  add(proofEntry('worktreeReleased', 'Worktree 已释放', proof.worktreeReleased, { boolean: true }));
  add(proofEntry('worktreeReason', 'Worktree 原因', proof.worktreeReason));
  add(proofEntry('liveness', '存活检查', proof.liveness));
  add(proofEntry('remoteProof', '远程证明', proof.remoteProof));
  add(proofEntry('detail', '详情', proof.detail));

  if (!entries.length) {
    return {
      present: false,
      confirmed,
      headline: '停止证明',
      summary: '',
      entries: []
    };
  }

  const summaryParts: string[] = [];
  const settledReasons = new Set([
    'already_settled',
    'already_exited',
    'already_not_running',
    'no_code_run',
    'no_runner'
  ]);
  const confirmsProcessExitReasons = new Set([
    'signaled',
    'remote_stop_confirmed',
    'stop_confirmed'
  ]);
  if (confirmed === false) {
    if (reason) summaryParts.push(`未确认：${stopReasonLabel(reason)}`);
    else summaryParts.push('未确认进程退出');
  } else {
    if (reason && settledReasons.has(reason)) {
      summaryParts.push(stopReasonLabel(reason));
    } else {
      if (signaled === true) {
        summaryParts.push(sequence ? `已发送 ${sequence}` : '已发送停止信号');
      } else if (signaled === false) {
        summaryParts.push('未发送停止信号');
      } else if (sequence) {
        summaryParts.push(`信号 ${sequence}`);
      }
      if (reason) {
        const reasonText = stopReasonLabel(reason);
        if (reason === 'signaled' && signaled === true) {
          // The signal sequence above already carries this reason.
        } else if (!summaryParts.includes(reasonText)) {
          summaryParts.push(reasonText);
        }
      }
      if (confirmed === true) {
        summaryParts.push(
          confirmsProcessExitReasons.has(reason) || signaled === true
            ? '进程退出已确认'
            : '已确认停止'
        );
      }
    }
  }
  if (proof.groupVerifiedGone === true) {
    if (!summaryParts.includes('进程组已退出')) summaryParts.push('进程组已退出');
  } else if (proof.groupAlive === true) {
    summaryParts.push('进程组仍在运行');
  } else if (proof.groupAlive === false && !summaryParts.includes('进程组已退出')) {
    summaryParts.push('进程组已退出');
  }
  if (!summaryParts.length) summaryParts.push('已记录停止信息');

  return {
    present: true,
    confirmed,
    headline: confirmed === true ? '停止已确认' : confirmed === false ? '停止未确认' : '停止证明',
    summary: summaryParts.join(' · '),
    entries
  };
}

export function readResidualResources(value: unknown): ResidualResources {
  if (!Array.isArray(value)) return { entries: [], total: 0 };
  const entries: ResidualResourceEntry[] = [];
  let total = 0;
  for (const [index, raw] of value.entries()) {
    const formatted = safeDisplayValue(raw, 0);
    if (!formatted) continue;
    total += 1;
    if (entries.length >= 12) continue;
    const bounded = boundedEvidenceValue(formatted, 88, 500);
    entries.push({
      id: `residual-${index}`,
      ...bounded
    });
  }
  return { entries, total };
}

export function readCircuitBrokenInfo(worker: Worker, task?: Task): CircuitBrokenInfo {
  const details = asRecord(worker.errorDetails);
  const broken =
    worker.circuitBroken === true ||
    (task?.circuitBroken === true && text(worker.status).toLowerCase() === 'failed');
  const read = (key: string, fallbackKey = key): unknown => {
    if (Object.prototype.hasOwnProperty.call(worker, key)) return worker[key];
    if (hasOwn(details, fallbackKey)) return details?.[fallbackKey];
    return undefined;
  };
  const startFailures = Number(worker.startFailures);
  const attempt = Number(worker.attempt);
  const retryPolicyRaw = read('retryPolicy');
  return {
    broken,
    startFailures:
      Number.isFinite(startFailures) && startFailures > 0 ? String(Math.floor(startFailures)) : '',
    attempt: Number.isFinite(attempt) && attempt > 1 ? String(Math.floor(attempt)) : '',
    retryPolicy: retryPolicyRaw === undefined ? '' : retryPolicyLabel(retryPolicyRaw),
    automaticRetry:
      read('automaticRetry') === undefined ? '' : booleanLabel(read('automaticRetry')),
    retryable: read('retryable') === undefined ? '' : booleanLabel(read('retryable'))
  };
}
