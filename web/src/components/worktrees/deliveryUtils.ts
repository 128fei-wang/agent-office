export interface DeliveryDiff {
  scope: string;
  files: string[];
  filesChanged: number;
  additions: number;
  deletions: number;
  truncated: boolean;
}

export interface DeliveryPrWatch {
  id: string;
  prUrl: string;
  enabled: boolean;
  lastActionAt: string;
  lastActionInfo: Record<string, unknown>;
  lastError: string;
}

export interface DeliveryData {
  target: {
    codeRunId: string;
    workspaceId: string;
    title: string;
    agentKind: string;
    model: string;
    status: string;
    branch: string;
    worktree: string;
    createdAt: string;
    endedAt: string;
    mainSessionId: string;
  };
  diff: DeliveryDiff;
  checks: {
    commit: string;
    pushedAt: string;
    pushedRemote: string;
    prUrl: string;
    prWatch: DeliveryPrWatch | null;
    tests: {
      command: string;
      outputTail: string;
    };
  };
  comments: {
    total: number;
    open: number;
    sent: number;
  };
  annotations: {
    count: number;
  };
  verdicts: unknown[];
  rework: {
    attempts: number;
    max: number;
    history: unknown[];
  };
  evidence: {
    id: string;
    label: string;
    value: string;
  }[];
  actions: {
    id: string;
    label: string;
    url?: string;
  }[];
}

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  review: '待验收',
  done: '已完成',
  failed: '失败',
  waiting_approval: '待验收',
  working: '进行中',
  blocked: '已阻塞',
  idle: '空闲'
};

const DELIVERY_SCOPE_LABELS: Record<string, string> = {
  turn: '本轮改动',
  uncommitted: '未提交',
  branch: '分支',
  commit: 'Commit'
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function rawText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function bool(value: unknown): boolean {
  return value === true;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed) result.push(trimmed);
  }
  return result;
}

function normalizePrWatch(value: unknown): DeliveryPrWatch | null {
  if (!isRecord(value)) return null;
  return {
    id: text(value.id),
    prUrl: text(value.prUrl),
    enabled: bool(value.enabled),
    lastActionAt: text(value.lastActionAt),
    lastActionInfo: isRecord(value.lastActionInfo) ? { ...value.lastActionInfo } : {},
    lastError: text(value.lastError)
  };
}

function normalizeEvidence(value: unknown): DeliveryData['evidence'] {
  if (!Array.isArray(value)) return [];
  const result: DeliveryData['evidence'] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const entry = {
      id: text(item.id),
      label: text(item.label),
      value: text(item.value)
    };
    if (!entry.id && !entry.label && !entry.value) continue;
    result.push(entry);
  }
  return result;
}

function normalizeActions(value: unknown): DeliveryData['actions'] {
  if (!Array.isArray(value)) return [];
  const result: DeliveryData['actions'] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = text(item.id);
    const label = text(item.label);
    if (!id && !label) continue;
    const url = text(item.url);
    const action: DeliveryData['actions'][number] = { id, label };
    if (url) action.url = url;
    result.push(action);
  }
  return result;
}

/**
 * 归一化交付卡原始响应（兼容 `{delivery: {...}}` 包装与裸 delivery 对象）。
 * 非对象输入返回 null；字段缺失或类型垃圾时降级为默认值，不抛异常。
 */
export function normalizeDelivery(raw: unknown): DeliveryData | null {
  if (!isRecord(raw)) return null;
  let source: Record<string, unknown> = raw;
  if (
    'delivery' in raw &&
    !('target' in raw) &&
    !('diff' in raw) &&
    !('checks' in raw) &&
    !('actions' in raw)
  ) {
    if (!isRecord(raw.delivery)) return null;
    source = raw.delivery;
  }

  const target = isRecord(source.target) ? source.target : {};
  const diff = isRecord(source.diff) ? source.diff : {};
  const checks = isRecord(source.checks) ? source.checks : {};
  const tests = isRecord(checks.tests) ? checks.tests : {};
  const comments = isRecord(source.comments) ? source.comments : {};
  const annotations = isRecord(source.annotations) ? source.annotations : {};
  const rework = isRecord(source.rework) ? source.rework : {};

  return {
    target: {
      codeRunId: text(target.codeRunId),
      workspaceId: text(target.workspaceId),
      title: text(target.title),
      agentKind: text(target.agentKind),
      model: text(target.model),
      status: text(target.status),
      branch: text(target.branch),
      worktree: text(target.worktree),
      createdAt: text(target.createdAt),
      endedAt: text(target.endedAt),
      mainSessionId: text(target.mainSessionId)
    },
    diff: {
      scope: text(diff.scope),
      files: stringList(diff.files),
      filesChanged: count(diff.filesChanged),
      additions: count(diff.additions),
      deletions: count(diff.deletions),
      truncated: bool(diff.truncated)
    },
    checks: {
      commit: text(checks.commit),
      pushedAt: text(checks.pushedAt),
      pushedRemote: text(checks.pushedRemote),
      prUrl: text(checks.prUrl),
      prWatch: normalizePrWatch(checks.prWatch),
      tests: {
        command: text(tests.command),
        outputTail: rawText(tests.outputTail)
      }
    },
    comments: {
      total: count(comments.total),
      open: count(comments.open),
      sent: count(comments.sent)
    },
    annotations: {
      count: count(annotations.count)
    },
    verdicts: Array.isArray(source.verdicts) ? [...source.verdicts] : [],
    rework: {
      attempts: count(rework.attempts),
      max: count(rework.max),
      history: Array.isArray(rework.history) ? [...rework.history] : []
    },
    evidence: normalizeEvidence(source.evidence),
    actions: normalizeActions(source.actions)
  };
}

export function deliveryStatusLabel(status: string): string {
  if (typeof status !== 'string') return '';
  const key = status.trim();
  return DELIVERY_STATUS_LABELS[key] || status;
}

export function deliveryScopeLabel(scope: string): string {
  if (typeof scope !== 'string') return '';
  const key = scope.trim();
  return DELIVERY_SCOPE_LABELS[key] || scope;
}

export function shortSha(value: string): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.length >= 8 ? trimmed.slice(0, 8) : trimmed;
}

export function formatTail(text: string, max = 1200): string {
  if (typeof text !== 'string' || !text) return '';
  const limit = typeof max === 'number' && Number.isFinite(max) ? Math.floor(max) : 1200;
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  return text.slice(text.length - limit);
}

export function buildDeliverySummary(data: DeliveryData): string {
  const target = data?.target;
  const diff = data?.diff;
  const checks = data?.checks;
  const tests = checks?.tests;
  const comments = data?.comments;
  const annotations = data?.annotations;

  const title = text(target?.title) || text(target?.codeRunId) || '未命名任务';
  const codeRunId = text(target?.codeRunId) || '—';
  const branch = text(target?.branch) || '—';
  const rawStatus = text(target?.status);
  const status = deliveryStatusLabel(rawStatus) || '未知';
  const testCommand = text(tests?.command) || '未记录测试命令';
  const commit = text(checks?.commit);
  const prUrl = text(checks?.prUrl) || '未创建 PR';

  return [
    `交付卡 · ${title}`,
    `Run: ${codeRunId} · 分支 ${branch} · 状态 ${status}`,
    `改动：${count(diff?.filesChanged)} 个文件 +${count(diff?.additions)} -${count(diff?.deletions)}`,
    `测试：${testCommand}`,
    `Commit：${commit ? shortSha(commit) : '未提交'}`,
    `PR：${prUrl}`,
    `评论：共 ${count(comments?.total)} · 待处理 ${count(comments?.open)} · 已送达 ${count(comments?.sent)}`,
    `批注：${count(annotations?.count)} 条`
  ].join('\n');
}
