import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { PrWatch } from '../../api/types';
import { errorMessage, formatTime } from '../../utils/format';
import { codeRunErrorCode } from './codeRunErrors';
import './review.css';

export interface PrWatchPanelProps {
  runId?: string;
  codeRunId: string;
  prUrl: string;
  onWatchChanged?: () => void;
}

type BusyAction = 'create' | 'check' | 'toggle' | 'refresh' | 'delete';
type NoticeTone = 'success' | 'warning' | 'neutral';

interface ActionView {
  text: string;
  tone: NoticeTone;
  triggered: boolean;
}

interface FailingCheckView {
  name: string;
  detail: string;
}

const PR_WATCH_ERROR_MESSAGES: Record<string, string> = {
  bad_pr_url: 'PR 链接格式不正确',
  pr_not_created: 'PR 尚未创建或缺少有效链接',
  pr_url_mismatch: 'PR 链接与当前运行不匹配',
  code_run_mismatch: '当前代码运行与审阅记录不匹配',
  run_removed: '运行已被移除，无法开启或查看看护',
  not_found: '未找到对应的运行或 PR 看护',
  gh_missing: '未检测到 GitHub CLI (gh) 或未登录，无法轮询 PR',
  gh_failed: '读取 PR 状态失败',
  gh_timeout: '读取 PR 状态超时',
  timeout: '请求超时，请稍后重试'
};

const PR_STATE_LABELS: Record<string, string> = {
  OPEN: '开放中',
  CLOSED: '已关闭',
  MERGED: '已合并'
};

const MERGEABLE_LABELS: Record<string, string> = {
  MERGEABLE: '可合并',
  CONFLICTING: '存在合并冲突',
  UNKNOWN: '未知'
};

const MERGE_STATE_LABELS: Record<string, string> = {
  CLEAN: '无冲突',
  DIRTY: '存在合并冲突',
  BLOCKED: '已阻塞',
  BEHIND: '落后于目标分支',
  UNSTABLE: '检查不稳定',
  HAS_HOOKS: '有状态检查',
  DRAFT: '草稿',
  UNKNOWN: '未知'
};

const REVIEW_DECISION_LABELS: Record<string, string> = {
  CHANGES_REQUESTED: '要求修改',
  APPROVED: '已批准',
  REVIEW_REQUIRED: '等待审阅',
  COMMENTED: '已评论',
  DISMISSED: '已忽略'
};

const ACTION_REASON_LABELS: Record<string, string> = {
  duplicate: '重复状态，未重复通知',
  no_action: '无需处理',
  watch_paused: '看护已暂停',
  run_paused: '协调者未运行',
  run_not_coordinator: '当前 Run 没有协调者，未发送提醒',
  run_missing: '关联的 Run 不存在',
  run_removed: '关联的 Run 已归档/移除',
  pr_closed: 'PR 已关闭',
  pr_merged: 'PR 已合并',
  merge_conflict: 'PR 存在合并冲突',
  changes_requested: '审阅要求修改',
  failing_checks: '检查失败',
  new_comments: '有新评论',
  new_reviews: '有新审阅',
  state_changed: 'PR 状态变化',
  triggered: '已通知协调者'
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asCount(value: unknown): number | null {
  const count = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(count) || count < 0) return null;
  return Math.floor(count);
}

function asWatch(value: unknown): PrWatch | null {
  const record = asRecord(value);
  const id = asText(record.id);
  if (!id) return null;
  return {
    ...(record as Partial<PrWatch>),
    id,
    runId: asText(record.runId),
    enabled: record.enabled === true
  } as PrWatch;
}

function selectWatch(watches: unknown, codeRunId: string, prUrl: string): PrWatch | null {
  if (!Array.isArray(watches)) return null;
  const rows = watches.map(asWatch).filter((row): row is PrWatch => !!row);
  const normalizedPrUrl = prUrl.trim();
  const normalizedCodeRunId = codeRunId.trim();
  const exact = rows.find(
    (row) =>
      !!normalizedCodeRunId &&
      asText(row.codeRunId) === normalizedCodeRunId &&
      asText(row.prUrl) === normalizedPrUrl
  );
  if (exact) return exact;
  return rows.find((row) => !!normalizedPrUrl && asText(row.prUrl) === normalizedPrUrl) || null;
}

function payloadFailure(value: unknown, fallback: string): Error | null {
  const record = asRecord(value);
  const hasError = !!asText(record.error);
  if (record.ok !== false && !hasError) return null;
  return Object.assign(new Error(asText(record.error) || fallback), {
    code: asText(record.code),
    payload: record
  });
}

function formatWatchError(code: string, diagnostic: string): string {
  const normalizedCode = code.trim();
  const normalizedDiagnostic = diagnostic.trim();
  const friendly = PR_WATCH_ERROR_MESSAGES[normalizedCode] || '';
  if (!friendly) {
    if (normalizedDiagnostic) return normalizedDiagnostic;
    return normalizedCode ? `操作失败（${normalizedCode}）` : '操作失败，请稍后重试';
  }
  if (!normalizedDiagnostic) return friendly;
  const detail = normalizedDiagnostic.includes(normalizedCode)
    ? normalizedDiagnostic
    : `${normalizedCode}: ${normalizedDiagnostic}`;
  if (detail.includes(friendly)) return detail;
  return `${friendly}（${detail}）`;
}

function watchErrorMessage(err: unknown): string {
  return formatWatchError(codeRunErrorCode(err), errorMessage(err));
}

function storedWatchError(watch: PrWatch): string {
  const code = asText(watch.lastErrorCode);
  const diagnostic = asText(watch.lastError);
  return code || diagnostic ? formatWatchError(code, diagnostic) : '';
}

function formatPolicySeconds(value: unknown): string {
  const count = asCount(value);
  if (count === null) return '';
  return `${count} 秒`;
}

function describeRecheckPolicy(value: unknown): string {
  const policy = asRecord(value);
  const hasKnownField =
    'failureImmediate' in policy ||
    'periodicSeconds' in policy ||
    'recoveryReset' in policy ||
    'backoffSeconds' in policy ||
    'maxBackoffSeconds' in policy;
  if (!hasKnownField) return '按默认间隔周期复检';
  const parts: string[] = [];
  if (policy.failureImmediate === true) parts.push('失败立即复检');
  else if (policy.failureImmediate === false) parts.push('失败不立即复检');
  const periodic = asCount(policy.periodicSeconds);
  if (periodic === 0) parts.push('周期复检关闭');
  else if (periodic !== null) parts.push(`每 ${periodic} 秒强制复检`);
  if (policy.recoveryReset === true) parts.push('恢复后重置');
  else if (policy.recoveryReset === false) parts.push('恢复不重置');
  const backoff = formatPolicySeconds(policy.backoffSeconds);
  const maxBackoff = formatPolicySeconds(policy.maxBackoffSeconds);
  if (backoff && maxBackoff) parts.push(`退避 ${backoff} → ${maxBackoff}`);
  return parts.join(' · ');
}

function mappedLabel(raw: string, labels: Record<string, string>): string {
  return labels[raw.toUpperCase()] || raw;
}

function reasonLabel(reason: string): string {
  const normalized = reason.trim();
  if (!normalized) return '';
  return (
    ACTION_REASON_LABELS[normalized] || ACTION_REASON_LABELS[normalized.toLowerCase()] || normalized
  );
}

function describeCheckAction(value: unknown): ActionView {
  const action = asRecord(value);
  const triggered = action.triggered === true;
  const reason = asText(action.reason);
  if (triggered) {
    const label = reasonLabel(reason);
    const suffix = label && label !== '已通知协调者' ? `（${label}）` : '';
    return {
      text: `已通知协调者${suffix}`,
      tone: 'success',
      triggered: true
    };
  }
  if (!reason) {
    return { text: '检查完成，未触发通知', tone: 'neutral', triggered: false };
  }
  const paused = reason === 'watch_paused' || reason === 'run_paused';
  return {
    text: reasonLabel(reason),
    tone: paused ? 'warning' : 'neutral',
    triggered: false
  };
}

function describeLastAction(at: unknown, info: unknown): ActionView | null {
  const action = asRecord(info);
  const actionAt = asText(at);
  const hasInfo = !!info && typeof info === 'object' && Object.keys(action).length > 0;
  if (!actionAt && !hasInfo) return null;
  if (actionAt && !hasInfo) {
    return {
      text: `已于 ${formatTime(actionAt)} 通知协调者`,
      tone: 'success',
      triggered: true
    };
  }
  const outcome = describeCheckAction(action);
  if (outcome.triggered) {
    const formattedTime = actionAt ? formatTime(actionAt) : '';
    const reason = asText(action.reason);
    const label = reasonLabel(reason);
    const suffix = label && label !== '已通知协调者' ? `（${label}）` : '';
    return {
      ...outcome,
      text: `${formattedTime ? `已于 ${formattedTime} 通知协调者` : '已通知协调者'}${suffix}`
    };
  }
  return {
    ...outcome,
    text: `最近动作：${outcome.text}`
  };
}

function failingCheckViews(value: unknown): FailingCheckView[] {
  if (!Array.isArray(value)) return [];
  const rows: FailingCheckView[] = [];
  value.forEach((entry) => {
    if (typeof entry === 'string') {
      const name = entry.trim();
      if (name) rows.push({ name, detail: '' });
      return;
    }
    const record = asRecord(entry);
    const name = asText(record.name) || '未命名检查';
    const detail = [asText(record.conclusion), asText(record.status)]
      .filter((item, index, list) => !!item && list.indexOf(item) === index)
      .join(' · ');
    rows.push({ name, detail });
  });
  return rows;
}

export function PrWatchPanel({ runId = '', codeRunId, prUrl, onWatchChanged }: PrWatchPanelProps) {
  const [watch, setWatch] = useState<PrWatch | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeTone, setNoticeTone] = useState<NoticeTone>('neutral');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const mountedRef = useRef(true);
  const scopeTokenRef = useRef(0);
  const listTokenRef = useRef(0);
  const busyRef = useRef(false);
  const onWatchChangedRef = useRef(onWatchChanged);
  onWatchChangedRef.current = onWatchChanged;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeTokenRef.current += 1;
      listTokenRef.current += 1;
      busyRef.current = false;
    };
  }, []);

  const loadWatches = useCallback(async (): Promise<void> => {
    const scopeToken = scopeTokenRef.current;
    const listToken = listTokenRef.current + 1;
    listTokenRef.current = listToken;
    if (!runId || !prUrl) {
      if (mountedRef.current && listTokenRef.current === listToken) setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError('');
    const fetcher = api.listPrWatches as typeof api.listPrWatches | undefined;
    if (typeof fetcher !== 'function') {
      if (mountedRef.current && listTokenRef.current === listToken) {
        setLoading(false);
        setLoadError('PR 看护服务暂不可用');
      }
      return;
    }

    try {
      const data = await fetcher(runId);
      if (
        !mountedRef.current ||
        scopeTokenRef.current !== scopeToken ||
        listTokenRef.current !== listToken
      ) {
        return;
      }
      setWatch(selectWatch(data?.watches, codeRunId, prUrl));
    } catch (err) {
      if (
        !mountedRef.current ||
        scopeTokenRef.current !== scopeToken ||
        listTokenRef.current !== listToken
      ) {
        return;
      }
      setLoadError(watchErrorMessage(err));
    } finally {
      if (
        mountedRef.current &&
        scopeTokenRef.current === scopeToken &&
        listTokenRef.current === listToken
      ) {
        setLoading(false);
      }
    }
  }, [codeRunId, prUrl, runId]);

  useEffect(() => {
    scopeTokenRef.current += 1;
    listTokenRef.current += 1;
    busyRef.current = false;
    setWatch(null);
    setLoading(false);
    setLoadError('');
    setBusyAction(null);
    setActionError('');
    setNotice('');
    setNoticeTone('neutral');
    setConfirmDelete(false);
    if (runId && prUrl) void loadWatches();

    return () => {
      scopeTokenRef.current += 1;
      listTokenRef.current += 1;
    };
  }, [codeRunId, loadWatches, prUrl, runId]);

  function beginAction(action: BusyAction): boolean {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusyAction(action);
    setActionError('');
    setNotice('');
    setNoticeTone('neutral');
    return true;
  }

  function finishAction(scopeToken: number): void {
    if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
    busyRef.current = false;
    setBusyAction(null);
  }

  async function handleCreate(): Promise<void> {
    if (!runId || !prUrl) {
      setActionError(
        !runId ? '缺少运行 ID，无法开启 PR 看护' : '缺少有效的 PR 链接，无法开启 PR 看护'
      );
      return;
    }
    if (!beginAction('create')) return;
    const scopeToken = scopeTokenRef.current;

    try {
      const data = await api.createPrWatch({ runId, codeRunId, prUrl });
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      const failure = payloadFailure(data, '服务端未确认开启 PR 看护');
      if (failure) throw failure;
      const nextWatch = asWatch(asRecord(data).watch);
      if (!nextWatch) {
        throw Object.assign(new Error('服务端未返回 PR 看护记录'), {
          code: 'invalid_response'
        });
      }
      const existing = asRecord(data).existing === true;
      setWatch(nextWatch);
      setNotice(existing ? '已加载已有 PR 看护' : '已开启 PR 看护');
      setNoticeTone('success');
      onWatchChangedRef.current?.();
    } catch (err) {
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      setActionError(watchErrorMessage(err));
    } finally {
      finishAction(scopeToken);
    }
  }

  async function handleCheck(): Promise<void> {
    const current = watch;
    if (!current || !beginAction('check')) return;
    const scopeToken = scopeTokenRef.current;

    try {
      const data = await api.checkPrWatch(current.id);
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      const nextWatch = asWatch(asRecord(data).watch);
      if (!nextWatch) {
        const failure =
          payloadFailure(data, '服务端未返回 PR 检查结果') ||
          Object.assign(new Error('服务端未返回 PR 看护记录'), { code: 'invalid_response' });
        throw failure;
      }
      setWatch(nextWatch);
      const check = asRecord(asRecord(data).check);
      if (check.ok !== true) {
        const code = asText(check.code) || asText(nextWatch.lastErrorCode);
        const diagnostic = asText(check.error) || asText(nextWatch.lastError) || '服务端检查未通过';
        setActionError(formatWatchError(code, diagnostic));
        setNotice('');
        setNoticeTone('neutral');
      } else {
        const outcome = describeCheckAction(check.action);
        setActionError('');
        setNotice(outcome.text);
        setNoticeTone(outcome.tone);
      }
      onWatchChangedRef.current?.();
    } catch (err) {
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      setActionError(watchErrorMessage(err));
    } finally {
      finishAction(scopeToken);
    }
  }

  async function handleToggle(): Promise<void> {
    const current = watch;
    if (!current || !beginAction('toggle')) return;
    const scopeToken = scopeTokenRef.current;
    const nextEnabled = current.enabled !== true;

    try {
      const data = await api.togglePrWatch(current.id, nextEnabled);
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      const failure = payloadFailure(data, '服务端未确认更新 PR 看护');
      if (failure) throw failure;
      const nextWatch = asWatch(asRecord(data).watch);
      if (!nextWatch) {
        throw Object.assign(new Error('服务端未返回 PR 看护记录'), {
          code: 'invalid_response'
        });
      }
      setWatch(nextWatch);
      setNotice(nextEnabled ? '已恢复 PR 看护' : '已暂停 PR 看护');
      setNoticeTone(nextEnabled ? 'success' : 'warning');
      onWatchChangedRef.current?.();
    } catch (err) {
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      setActionError(watchErrorMessage(err));
    } finally {
      finishAction(scopeToken);
    }
  }

  async function handleRefresh(): Promise<void> {
    const current = watch;
    if (!current || !beginAction('refresh')) return;
    const scopeToken = scopeTokenRef.current;

    try {
      const data = await api.getPrWatch(current.id);
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      const failure = payloadFailure(data, '服务端未返回 PR 看护状态');
      if (failure) throw failure;
      const nextWatch = asWatch(asRecord(data).watch);
      if (!nextWatch) {
        throw Object.assign(new Error('服务端未返回 PR 看护记录'), {
          code: 'invalid_response'
        });
      }
      setWatch(nextWatch);
      setNotice('已更新 PR 看护状态');
      setNoticeTone('success');
    } catch (err) {
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      setActionError(watchErrorMessage(err));
    } finally {
      finishAction(scopeToken);
    }
  }

  function openDeleteConfirm(): void {
    if (busyRef.current) return;
    setActionError('');
    setNotice('');
    setConfirmDelete(true);
  }

  function cancelDelete(): void {
    if (busyAction === 'delete') return;
    setActionError('');
    setConfirmDelete(false);
  }

  async function handleDelete(): Promise<void> {
    const current = watch;
    if (!current || !beginAction('delete')) return;
    const scopeToken = scopeTokenRef.current;

    try {
      const data = await api.deletePrWatch(current.id);
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      const failure = payloadFailure(data, '服务端未确认停止 PR 看护');
      if (failure) throw failure;
      if (asRecord(data).removed === false) {
        throw Object.assign(new Error('服务端未确认移除 PR 看护'), {
          code: 'remove_failed'
        });
      }
      setWatch(null);
      setConfirmDelete(false);
      setNotice('已停止 PR 看护');
      setNoticeTone('success');
      onWatchChangedRef.current?.();
    } catch (err) {
      if (!mountedRef.current || scopeTokenRef.current !== scopeToken) return;
      setActionError(watchErrorMessage(err));
    } finally {
      finishAction(scopeToken);
    }
  }

  const busy = busyAction !== null;
  const watchEnabled = watch?.enabled === true;
  const lastStatus = asRecord(watch?.lastStatus);
  const hasLastStatus = !!watch?.lastStatus && Object.keys(lastStatus).length > 0;
  const stateRaw = asText(lastStatus.state);
  const mergeableRaw = asText(lastStatus.mergeable);
  const mergeStateRaw = asText(lastStatus.mergeStateStatus);
  const reviewRaw = asText(lastStatus.reviewDecision);
  const hasConflict =
    mergeableRaw.toUpperCase() === 'CONFLICTING' || mergeStateRaw.toUpperCase() === 'DIRTY';
  const reviewTone =
    reviewRaw.toUpperCase() === 'CHANGES_REQUESTED'
      ? 'danger'
      : reviewRaw.toUpperCase() === 'APPROVED'
        ? 'success'
        : reviewRaw
          ? 'warning'
          : 'neutral';

  const checks = asRecord(lastStatus.checks);
  const hasChecks = !!lastStatus.checks && typeof lastStatus.checks === 'object';
  const totalChecks = asCount(checks.total) ?? 0;
  const passingChecks = asCount(checks.passing) ?? 0;
  const failingChecks = asCount(checks.failing) ?? 0;
  const pendingChecks = asCount(checks.pending) ?? 0;
  const skippedChecks = asCount(checks.skipped) ?? 0;
  const failingItems = failingCheckViews(lastStatus.failingChecks);
  const visibleFailingItems = failingItems.slice(0, 5);

  const commentsCount = asCount(lastStatus.commentsCount);
  const reviewsCount = asCount(lastStatus.reviewsCount);
  const polls = asCount(watch?.polls) ?? 0;
  const lastAction = watch ? describeLastAction(watch.lastActionAt, watch.lastActionInfo) : null;
  const persistedError = watch ? storedWatchError(watch) : '';
  const webhookStatus = asRecord(watch?.webhook);
  const webhookConfigured = webhookStatus.configured === true;
  const webhookEndpoint = asText(webhookStatus.endpoint);
  const hasWatchSecret = webhookStatus.hasWatchSecret === true;
  const hasGlobalSecret = webhookStatus.hasGlobalSecret === true;
  const nextCheckAt = asText(watch?.nextCheckAt);
  const lastWebhookAt = asText(watch?.lastWebhookAt);
  const lastWebhookEvent = asText(watch?.lastWebhookEvent);
  const lastWebhookAction = asText(watch?.lastWebhookAction);
  const recheckPolicyText = describeRecheckPolicy(watch?.recheckPolicy);
  const missingReason = !runId
    ? '缺少运行 ID，暂时无法开启或查询 PR 看护。'
    : !prUrl
      ? '缺少有效的 PR 链接，暂时无法开启 PR 看护。'
      : '';
  const canQuery = !!runId && !!prUrl;
  const showStart = !watch && !loading && !loadError;
  const startDisabled = !canQuery || busy;

  return (
    <section className="ao-pr-watch" data-testid="pr-watch-panel" aria-label="PR 看护">
      {watch ? (
        <div
          className="ao-pr-watch__card"
          data-testid="pr-watch-card"
          data-watch-id={watch.id}
          data-enabled={watchEnabled ? 'true' : 'false'}
        >
          <div className="ao-pr-watch__head">
            <div className="ao-pr-watch__heading">
              <strong>PR 看护</strong>
              {asText(watch.branch) ? (
                <span className="ao-pr-watch__branch">
                  分支：<code>{asText(watch.branch)}</code>
                </span>
              ) : null}
            </div>
            <span className="ao-badge" data-tone={watchEnabled ? 'success' : 'warning'}>
              {watchEnabled ? '看护中' : '已暂停'}
            </span>
          </div>

          <p className="ao-pr-watch__copy">
            看护只轮询 PR 并在失败、冲突、要求修改或新评论时提醒协调者，不会自动合并 PR。
          </p>

          {notice ? (
            <div
              className="ao-pr-watch__notice"
              role="status"
              data-tone={noticeTone}
              data-testid="pr-watch-notice"
            >
              {notice}
            </div>
          ) : null}

          {actionError ? (
            <div className="ao-pr-watch__error" role="alert" data-testid="pr-watch-error">
              {actionError}
            </div>
          ) : null}

          {hasLastStatus ? (
            <div className="ao-pr-watch__status" data-testid="pr-watch-status">
              {hasConflict ? (
                <div
                  className="ao-pr-watch__conflict"
                  role="status"
                  data-testid="pr-watch-conflict"
                >
                  <strong>存在合并冲突</strong>
                  <span>{[mergeableRaw, mergeStateRaw].filter(Boolean).join(' · ')}</span>
                </div>
              ) : null}

              <dl className="ao-pr-watch__facts">
                {stateRaw ? (
                  <div>
                    <dt>PR 状态</dt>
                    <dd>
                      <span>{mappedLabel(stateRaw, PR_STATE_LABELS)}</span>
                      <code>{stateRaw}</code>
                    </dd>
                  </div>
                ) : null}
                {mergeableRaw && !hasConflict ? (
                  <div>
                    <dt>合并性</dt>
                    <dd>
                      <span>{mappedLabel(mergeableRaw, MERGEABLE_LABELS)}</span>
                      <code>{mergeableRaw}</code>
                    </dd>
                  </div>
                ) : null}
                {mergeStateRaw && !hasConflict ? (
                  <div>
                    <dt>合并状态</dt>
                    <dd>
                      <span>{mappedLabel(mergeStateRaw, MERGE_STATE_LABELS)}</span>
                      <code>{mergeStateRaw}</code>
                    </dd>
                  </div>
                ) : null}
                {reviewRaw ? (
                  <div>
                    <dt>审阅结论</dt>
                    <dd data-tone={reviewTone}>
                      <span>{mappedLabel(reviewRaw, REVIEW_DECISION_LABELS)}</span>
                      <code>{reviewRaw}</code>
                    </dd>
                  </div>
                ) : null}
              </dl>

              {hasChecks ? (
                <div
                  className="ao-pr-watch__checks"
                  data-testid="pr-watch-checks"
                  data-tone={
                    failingChecks > 0 ? 'danger' : pendingChecks > 0 ? 'warning' : 'success'
                  }
                >
                  <div className="ao-pr-watch__checks-head">
                    <span className="ao-pr-watch__label">检查</span>
                    {failingChecks > 0 ? <strong>失败 {failingChecks}</strong> : null}
                  </div>
                  <div className="ao-pr-watch__checks-counts">
                    <span>总计 {totalChecks}</span>
                    <span>通过 {passingChecks}</span>
                    <span>失败 {failingChecks}</span>
                    <span>等待 {pendingChecks}</span>
                    <span>跳过 {skippedChecks}</span>
                  </div>
                </div>
              ) : null}

              {visibleFailingItems.length > 0 ? (
                <div className="ao-pr-watch__failing" data-testid="pr-watch-failing-checks">
                  <span className="ao-pr-watch__label">失败检查</span>
                  <ul>
                    {visibleFailingItems.map((item, index) => (
                      <li key={`${item.name}-${index}`}>
                        <span>{item.name}</span>
                        {item.detail ? <span>{item.detail}</span> : null}
                      </li>
                    ))}
                  </ul>
                  {failingItems.length > visibleFailingItems.length ? (
                    <span className="ao-pr-watch__more">
                      另有 {failingItems.length - visibleFailingItems.length} 项失败检查
                    </span>
                  ) : null}
                </div>
              ) : null}

              {commentsCount !== null || reviewsCount !== null ? (
                <div className="ao-pr-watch__activity" data-testid="pr-watch-activity">
                  <span>评论 {commentsCount ?? 0}</span>
                  <span>审阅 {reviewsCount ?? 0}</span>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="ao-pr-watch__empty-status" role="status">
              尚未获取 PR 状态，点击“立即检查”读取远端信息。
            </p>
          )}

          <div className="ao-pr-watch__meta" data-testid="pr-watch-poll">
            <span>
              最近轮询：
              {asText(watch.lastPollAt) ? (
                <time dateTime={asText(watch.lastPollAt)}>
                  {formatTime(asText(watch.lastPollAt))}
                </time>
              ) : (
                '尚未轮询'
              )}
            </span>
            <span>轮询次数：{polls}</span>
          </div>

          <div className="ao-pr-watch__config" data-testid="pr-watch-config">
            <div className="ao-pr-watch__config-row" data-testid="pr-watch-webhook">
              <span className="ao-pr-watch__label">Webhook</span>
              <span
                className="ao-pr-watch__config-value"
                data-tone={webhookConfigured ? 'success' : 'neutral'}
              >
                {webhookConfigured ? '已配置' : '未配置（仅轮询）'}
              </span>
              {webhookConfigured && webhookEndpoint ? (
                <code className="ao-pr-watch__endpoint">{webhookEndpoint}</code>
              ) : null}
            </div>
            <div className="ao-pr-watch__config-row">
              <span className="ao-pr-watch__label">Webhook 鉴权</span>
              <span className="ao-pr-watch__config-value">
                {webhookConfigured
                  ? [hasWatchSecret ? '单 watch secret' : '', hasGlobalSecret ? '全局 secret' : '']
                      .filter(Boolean)
                      .join(' · ') || '已配置'
                  : '未配置，仍可手动或周期轮询'}
              </span>
              {webhookConfigured ? (
                <span className="ao-pr-watch__hint">HMAC-SHA256 / Token</span>
              ) : null}
            </div>
            <div className="ao-pr-watch__config-row" data-testid="pr-watch-policy">
              <span className="ao-pr-watch__label">复检策略</span>
              <span className="ao-pr-watch__config-value">{recheckPolicyText}</span>
            </div>
            {nextCheckAt ? (
              <div className="ao-pr-watch__config-row" data-testid="pr-watch-next-check">
                <span className="ao-pr-watch__label">下次复检</span>
                <time dateTime={nextCheckAt}>{formatTime(nextCheckAt)}</time>
              </div>
            ) : null}
            {lastWebhookAt ? (
              <div className="ao-pr-watch__config-row" data-testid="pr-watch-last-webhook">
                <span className="ao-pr-watch__label">最近 Webhook</span>
                <span className="ao-pr-watch__config-value">
                  {[lastWebhookEvent, lastWebhookAction].filter(Boolean).join(' · ') || '已接收'}
                  {' · '}
                  <time dateTime={lastWebhookAt}>{formatTime(lastWebhookAt)}</time>
                </span>
              </div>
            ) : null}
          </div>

          {lastAction ? (
            <div
              className="ao-pr-watch__action-state"
              role="status"
              data-tone={lastAction.tone}
              data-testid="pr-watch-last-action"
            >
              {lastAction.triggered ? <strong>{lastAction.text}</strong> : lastAction.text}
            </div>
          ) : null}

          {persistedError && !actionError ? (
            <div className="ao-pr-watch__error" role="alert" data-testid="pr-watch-last-error">
              {persistedError}
            </div>
          ) : null}

          <div className="ao-pr-watch__actions">
            <button
              type="button"
              className="ao-btn ao-btn--small ao-btn--primary"
              onClick={() => void handleCheck()}
              disabled={busy}
              aria-busy={busyAction === 'check' || undefined}
              title="立即从 GitHub 读取 PR 状态"
              data-testid="pr-watch-check"
            >
              {busyAction === 'check' ? '检查中…' : '立即检查'}
            </button>
            <button
              type="button"
              className="ao-btn ao-btn--small ao-btn--secondary"
              onClick={() => void handleToggle()}
              disabled={busy}
              aria-busy={busyAction === 'toggle' || undefined}
              title={watchEnabled ? '暂停 PR 看护' : '恢复 PR 看护'}
              data-testid="pr-watch-toggle"
            >
              {busyAction === 'toggle'
                ? watchEnabled
                  ? '暂停中…'
                  : '恢复中…'
                : watchEnabled
                  ? '暂停看护'
                  : '恢复看护'}
            </button>
            <button
              type="button"
              className="ao-btn ao-btn--small ao-btn--ghost"
              onClick={() => void handleRefresh()}
              disabled={busy}
              aria-busy={busyAction === 'refresh' || undefined}
              title="读取本地看护状态，不触发 GitHub 轮询"
              data-testid="pr-watch-refresh"
            >
              {busyAction === 'refresh' ? '刷新中…' : '刷新状态'}
            </button>
            <button
              type="button"
              className="ao-btn ao-btn--small ao-pr-watch__danger-btn"
              onClick={openDeleteConfirm}
              disabled={busy}
              aria-expanded={confirmDelete}
              title="停止并移除 PR 看护"
              data-testid="pr-watch-delete"
            >
              停止看护
            </button>
          </div>

          {confirmDelete ? (
            <div
              className="ao-pr-watch__confirm"
              role="group"
              aria-label="确认停止 PR 看护"
              data-testid="pr-watch-delete-confirmation"
            >
              <p>停止看护会删除此 PR 的看护配置，之后不再轮询或提醒协调者。</p>
              <div className="ao-pr-watch__confirm-actions">
                <button
                  type="button"
                  className="ao-btn ao-btn--small ao-btn--secondary"
                  onClick={cancelDelete}
                  disabled={busyAction === 'delete'}
                  title="取消停止看护"
                  data-testid="pr-watch-delete-cancel"
                >
                  取消
                </button>
                <button
                  type="button"
                  className="ao-btn ao-btn--small ao-pr-watch__danger-solid"
                  onClick={() => void handleDelete()}
                  disabled={busy}
                  aria-busy={busyAction === 'delete' || undefined}
                  title="确认停止看护"
                  data-testid="pr-watch-delete-confirm"
                >
                  {busyAction === 'delete' ? '停止中…' : '确认停止'}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="ao-pr-watch__empty">
          <div className="ao-pr-watch__head">
            <div className="ao-pr-watch__heading">
              <strong>PR 看护</strong>
            </div>
          </div>
          <p className="ao-pr-watch__copy">
            开启后只轮询 PR 并在失败、冲突、要求修改或新评论时提醒协调者，不会自动合并 PR。
          </p>

          {loading ? (
            <div className="ao-pr-watch__loading" role="status" data-testid="pr-watch-loading">
              <span className="ao-spinner" aria-hidden="true" />
              <span>正在查询 PR 看护状态…</span>
            </div>
          ) : null}

          {!loading && loadError ? (
            <div className="ao-pr-watch__error" role="alert" data-testid="pr-watch-error">
              <span>{loadError}</span>
              <button
                type="button"
                className="ao-btn ao-btn--small ao-btn--secondary"
                onClick={() => void loadWatches()}
                disabled={busy}
                title="重新读取 PR 看护列表"
                data-testid="pr-watch-refresh"
              >
                重试
              </button>
            </div>
          ) : null}

          {notice ? (
            <div
              className="ao-pr-watch__notice"
              role="status"
              data-tone={noticeTone}
              data-testid="pr-watch-notice"
            >
              {notice}
            </div>
          ) : null}

          {actionError ? (
            <div className="ao-pr-watch__error" role="alert" data-testid="pr-watch-error">
              {actionError}
            </div>
          ) : null}

          {showStart ? (
            <div className="ao-pr-watch__start">
              {missingReason ? (
                <p className="ao-pr-watch__hint" role="status">
                  {missingReason}
                </p>
              ) : (
                <p className="ao-pr-watch__hint">当前 PR 尚未开启看护。</p>
              )}
              <button
                type="button"
                className="ao-btn ao-btn--small ao-btn--primary"
                onClick={() => void handleCreate()}
                disabled={startDisabled}
                aria-busy={busyAction === 'create' || undefined}
                title={startDisabled ? missingReason || '正在处理中' : '开启 PR 看护'}
                data-testid="pr-watch-start"
              >
                {busyAction === 'create' ? '开启中…' : '开启 PR 看护'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
