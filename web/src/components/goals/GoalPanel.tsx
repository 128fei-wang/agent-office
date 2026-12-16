import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { GoalCheck, RunGoal } from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { errorMessage, formatTime } from '../../utils/format';
import { Modal } from '../modal/Modal';
import './goals.css';

export interface GoalPanelProps {
  runId: string;
  initialGoal?: RunGoal | null;
}

type GoalAction = '' | 'pause' | 'resume' | 'clear';

const GOAL_STATUS_LABELS: Record<string, string> = {
  active: '进行中',
  met: '已满足',
  max_reached: '已达上限',
  paused: '已暂停',
  cleared: '已清除'
};

const GOAL_ERROR_LABELS: Record<string, string> = {
  not_found: '运行不存在或已移除。',
  bad_goal_criteria: '完成标准不能为空，且不能超过 4000 个字符。',
  bad_goal_verify_command: '验证命令不能超过 2000 个字符。',
  bad_goal_max_iterations: '最大自动继续次数必须是 1–20 的整数。',
  bad_goal_paused: '暂停状态无效，请刷新后重试。',
  goal_not_set: '当前运行尚未设置目标。',
  goal_terminal: '目标已进入终态，无法暂停或继续。',
  timeout: '请求超时，请稍后重试。'
};

function goalErrorText(err: unknown): string {
  const object = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const code = object && typeof object.code === 'string' ? object.code : '';
  const friendly = GOAL_ERROR_LABELS[code];
  const raw = errorMessage(err);
  if (friendly && raw && !raw.includes(friendly)) return `${friendly}（${raw}）`;
  return friendly || raw || '目标操作失败';
}

function goalStatusLabel(status: string): string {
  return GOAL_STATUS_LABELS[status] || status || '未知';
}

function checkSourceLabel(source: string): string {
  if (source === 'command') return '命令验证';
  if (source === 'coordinator') return '协调者标记';
  return source || '未知来源';
}

function exitCodeText(exitCode: number | null | undefined): string {
  return exitCode === null || exitCode === undefined ? '—' : String(exitCode);
}

function CheckSummary({ check }: { check: GoalCheck }) {
  return (
    <div className="ao-goal-check">
      <div className="ao-goal-check__meta">
        <span className={`ao-goal-result${check.met ? ' is-met' : ''}`}>
          {check.met ? '已满足' : '未满足'}
        </span>
        <span>{checkSourceLabel(check.source)}</span>
        <span>exitCode：{exitCodeText(check.exitCode)}</span>
        <time dateTime={check.at}>{formatTime(check.at)}</time>
      </div>
      <pre className="ao-goal-check__summary">{check.summary || '无摘要'}</pre>
    </div>
  );
}

export function GoalPanel({ runId, initialGoal }: GoalPanelProps) {
  const setRunGoal = useWorkspaceStore((state) => state.setRunGoal);
  const toggleRunGoalPause = useWorkspaceStore((state) => state.toggleRunGoalPause);
  const clearRunGoal = useWorkspaceStore((state) => state.clearRunGoal);

  const [goal, setGoal] = useState<RunGoal | null>(initialGoal ?? null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [action, setAction] = useState<GoalAction>('');
  const [clearOpen, setClearOpen] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [criteria, setCriteria] = useState(initialGoal?.criteria || '');
  const [verifyCommand, setVerifyCommand] = useState(initialGoal?.verifyCommand || '');
  const [maxIterations, setMaxIterations] = useState(String(initialGoal?.maxIterations ?? 5));

  const latestPropGoalRef = useRef(initialGoal);
  const editingRef = useRef(editing);
  const formDirtyRef = useRef(false);
  const requestSeqRef = useRef(0);
  const savingRef = useRef(false);
  const actionRef = useRef<GoalAction>('');
  const cancelClearRef = useRef<HTMLButtonElement>(null);

  latestPropGoalRef.current = initialGoal;
  editingRef.current = editing;

  const loadGoal = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const data = await api.getRunGoal(runId);
      if (seq !== requestSeqRef.current) return;
      if (!editingRef.current && !formDirtyRef.current) setGoal(data.goal ?? null);
    } catch (err) {
      if (seq === requestSeqRef.current) setError(goalErrorText(err));
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [runId]);

  useEffect(() => {
    setGoal(latestPropGoalRef.current ?? null);
    setEditing(false);
    editingRef.current = false;
    formDirtyRef.current = false;
    setSaving(false);
    savingRef.current = false;
    setAction('');
    actionRef.current = '';
    setClearOpen(false);
    setError('');
    setNotice('');
    setCriteria(latestPropGoalRef.current?.criteria || '');
    setVerifyCommand(latestPropGoalRef.current?.verifyCommand || '');
    setMaxIterations(String(latestPropGoalRef.current?.maxIterations ?? 5));
    void loadGoal();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadGoal, runId]);

  useEffect(() => {
    if (initialGoal === undefined || editingRef.current || formDirtyRef.current) return;
    setGoal(initialGoal);
  }, [initialGoal]);

  function markDirty(): void {
    formDirtyRef.current = true;
    setNotice('');
    setError('');
  }

  function beginEdit(): void {
    if (!goal) return;
    editingRef.current = true;
    formDirtyRef.current = false;
    setCriteria(goal.criteria);
    setVerifyCommand(goal.verifyCommand || '');
    setMaxIterations(String(goal.maxIterations));
    setEditing(true);
    setNotice('');
    setError('');
  }

  function cancelEdit(): void {
    editingRef.current = false;
    formDirtyRef.current = false;
    setEditing(false);
    setError('');
    if (latestPropGoalRef.current !== undefined) setGoal(latestPropGoalRef.current);
  }

  async function saveGoal(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (savingRef.current) return;
    const normalizedCriteria = criteria.trim();
    const normalizedVerify = verifyCommand.trim();
    if (!normalizedCriteria) {
      setError('请填写完成标准。');
      return;
    }
    if (normalizedCriteria.length > 4000) {
      setError('完成标准不能超过 4000 个字符。');
      return;
    }
    if (normalizedVerify.length > 2000) {
      setError('验证命令不能超过 2000 个字符。');
      return;
    }
    const parsedMax = Number(maxIterations);
    if (!maxIterations.trim() || !Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 20) {
      setError('最大自动继续次数必须是 1–20 的整数。');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const updated = await setRunGoal(runId, {
        criteria: normalizedCriteria,
        verifyCommand: normalizedVerify,
        maxIterations: parsedMax
      });
      setGoal(updated);
      editingRef.current = false;
      formDirtyRef.current = false;
      setEditing(false);
      setNotice('目标已保存。');
    } catch (err) {
      setError(goalErrorText(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function changePause(paused: boolean): Promise<void> {
    if (actionRef.current) return;
    const nextAction: GoalAction = paused ? 'pause' : 'resume';
    actionRef.current = nextAction;
    setAction(nextAction);
    setError('');
    setNotice('');
    try {
      const updated = await toggleRunGoalPause(runId, paused);
      setGoal(updated);
      setNotice(paused ? '目标已暂停。' : '目标已继续。');
    } catch (err) {
      setError(goalErrorText(err));
    } finally {
      actionRef.current = '';
      setAction('');
    }
  }

  function openClearConfirm(): void {
    if (actionRef.current) return;
    setError('');
    setNotice('');
    setClearOpen(true);
  }

  function closeClearConfirm(): void {
    if (actionRef.current === 'clear') return;
    setClearOpen(false);
    setError('');
  }

  async function confirmClear(): Promise<void> {
    if (actionRef.current) return;
    actionRef.current = 'clear';
    setAction('clear');
    setError('');
    try {
      const cleared = await clearRunGoal(runId);
      setGoal(cleared);
      setClearOpen(false);
      setNotice('目标已清除，历史记录已保留。');
    } catch (err) {
      setError(goalErrorText(err));
    } finally {
      actionRef.current = '';
      setAction('');
    }
  }

  const showInitialLoading = loading && !goal && !editing;
  const formOpen = !goal || editing;
  const terminalNote =
    goal?.status === 'met'
      ? '目标已满足，不再自动继续。'
      : goal?.status === 'max_reached'
        ? '已达到最大自动继续次数，不再自动继续。'
        : goal?.status === 'paused'
          ? '目标已暂停，不会执行验证或自动继续。'
          : goal?.status === 'cleared'
            ? '目标已清除，历史记录保留供审计。'
            : '';
  const history = goal?.history ? [...goal.history].slice(-5).reverse() : [];

  const errorAlert = error ? (
    <p className="ao-panel-alert" role="alert" data-testid="goal-error">
      {error}
    </p>
  ) : null;

  return (
    <section className="ao-goal-panel" data-testid="goal-panel" aria-busy={loading || undefined}>
      <header className="ao-panel-toolbar">
        <div className="ao-panel-toolbar__title">
          <strong>目标</strong>
          {goal ? (
            <span className="ao-goal-status" data-testid="goal-status" data-status={goal.status}>
              {goalStatusLabel(goal.status)}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="ao-btn ao-btn--small ao-btn--ghost"
          onClick={() => void loadGoal()}
          disabled={loading || saving || Boolean(action)}
          aria-busy={loading || undefined}
          aria-label="刷新目标"
          data-testid="goal-refresh"
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </header>

      <div className="ao-panel-body">
        {!clearOpen ? errorAlert : null}
        {notice && !clearOpen ? (
          <p className="ao-panel-notice" role="status">
            {notice}
          </p>
        ) : null}

        {showInitialLoading ? (
          <div className="ao-panel-state" role="status" aria-busy="true">
            <span className="ao-spinner" aria-hidden="true" />
            <span>正在加载目标…</span>
          </div>
        ) : null}

        {!showInitialLoading && formOpen ? (
          <form className="ao-goal-form" onSubmit={(event) => void saveGoal(event)} noValidate>
            <div className="ao-panel-heading">
              <strong>{editing ? '编辑目标' : '设置完成目标'}</strong>
            </div>

            <label className="ao-field" htmlFor="goal-criteria">
              <span className="ao-field__label">
                完成标准 <span aria-hidden="true">*</span>
              </span>
              <textarea
                id="goal-criteria"
                className="ao-textarea"
                rows={4}
                required
                maxLength={4000}
                value={criteria}
                onChange={(event) => {
                  setCriteria(event.target.value);
                  markDirty();
                }}
                placeholder="描述必须满足的结果与验收范围"
                data-testid="goal-criteria-input"
              />
            </label>

            <label className="ao-field" htmlFor="goal-verify-command">
              <span className="ao-field__label">验证命令（可选）</span>
              <input
                id="goal-verify-command"
                className="ao-input"
                type="text"
                maxLength={2000}
                value={verifyCommand}
                onChange={(event) => {
                  setVerifyCommand(event.target.value);
                  markDirty();
                }}
                placeholder="例如：pnpm test"
                aria-describedby="goal-verify-help"
                data-testid="goal-verify-input"
              />
              <span id="goal-verify-help" className="ao-field__help">
                在工作区执行的验证命令，exit 0 视为满足
              </span>
            </label>

            <label className="ao-field" htmlFor="goal-max-iterations">
              <span className="ao-field__label">最大自动继续次数</span>
              <input
                id="goal-max-iterations"
                className="ao-input"
                type="number"
                inputMode="numeric"
                min={1}
                max={20}
                step={1}
                value={maxIterations}
                onChange={(event) => {
                  setMaxIterations(event.target.value);
                  markDirty();
                }}
                data-testid="goal-max-iterations"
              />
              <span className="ao-field__help">范围 1–20，默认 5 次。</span>
            </label>

            <div className="ao-panel-actions">
              <button
                type="submit"
                className="ao-btn ao-btn--primary"
                disabled={saving}
                aria-busy={saving || undefined}
                data-testid="goal-save"
              >
                {saving ? '保存中…' : '保存目标'}
              </button>
              {editing && goal ? (
                <button
                  type="button"
                  className="ao-btn ao-btn--secondary"
                  onClick={cancelEdit}
                  disabled={saving}
                >
                  取消编辑
                </button>
              ) : null}
            </div>
          </form>
        ) : null}

        {!showInitialLoading && goal && !editing ? (
          <div className="ao-goal-view">
            <section className="ao-goal-section">
              <span className="ao-section-label">完成标准</span>
              <p className="ao-goal-criteria">{goal.criteria}</p>
            </section>

            <section className="ao-goal-section">
              <span className="ao-section-label">验证方式</span>
              {goal.verifyCommand ? (
                <code className="ao-goal-command">{goal.verifyCommand}</code>
              ) : (
                <p className="ao-goal-muted">由协调者输出 GOAL_MET 判定</p>
              )}
            </section>

            <section className="ao-goal-section ao-goal-progress">
              <div>
                <span className="ao-section-label">自动继续</span>
                <p data-testid="goal-iteration">
                  已自动继续 {goal.iterations} / {goal.maxIterations}
                </p>
              </div>
              {terminalNote ? <p className="ao-goal-note">{terminalNote}</p> : null}
            </section>

            <section className="ao-goal-section" aria-labelledby="goal-last-check-title">
              <span className="ao-section-label" id="goal-last-check-title">
                最近检查
              </span>
              <div data-testid="goal-last-check">
                {goal.lastCheck ? (
                  <CheckSummary check={goal.lastCheck} />
                ) : (
                  <p className="ao-goal-muted">尚无检查记录</p>
                )}
              </div>
            </section>

            <section className="ao-goal-section">
              <span className="ao-section-label">最近历史</span>
              <div className="ao-goal-history" data-testid="goal-history">
                {history.length ? (
                  <ol className="ao-goal-history__list">
                    {history.map((entry, index) => (
                      <li key={`${entry.at}-${entry.iteration ?? index}-${index}`}>
                        <span className="ao-goal-history__iteration">
                          评估 #{entry.iteration ?? index}
                        </span>
                        <CheckSummary check={entry} />
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="ao-goal-muted">尚无评估记录</p>
                )}
              </div>
            </section>

            <div className="ao-goal-actions">
              {goal.status === 'active' ? (
                <button
                  type="button"
                  className="ao-btn ao-btn--secondary"
                  onClick={() => void changePause(true)}
                  disabled={Boolean(action)}
                  aria-busy={action === 'pause' || undefined}
                  data-testid="goal-pause"
                >
                  {action === 'pause' ? '暂停中…' : '暂停'}
                </button>
              ) : null}
              {goal.status === 'paused' ? (
                <button
                  type="button"
                  className="ao-btn ao-btn--primary"
                  onClick={() => void changePause(false)}
                  disabled={Boolean(action)}
                  aria-busy={action === 'resume' || undefined}
                  data-testid="goal-resume"
                >
                  {action === 'resume' ? '继续中…' : '继续'}
                </button>
              ) : null}
              <button
                type="button"
                className="ao-btn ao-btn--secondary"
                onClick={beginEdit}
                disabled={Boolean(action)}
                data-testid="goal-edit"
              >
                编辑
              </button>
              {goal.status !== 'cleared' ? (
                <button
                  type="button"
                  className="ao-btn ao-btn--ghost ao-goal-danger"
                  onClick={openClearConfirm}
                  disabled={Boolean(action)}
                  data-testid="goal-clear"
                >
                  清除
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <Modal
        open={clearOpen}
        onClose={closeClearConfirm}
        labelledBy="goal-clear-title"
        describedBy="goal-clear-description"
        initialFocusRef={cancelClearRef}
        busy={action === 'clear'}
        dialogClassName="ao-modal--sm"
        testId="goal-clear-modal"
      >
        <div className="ao-panel-modal">
          <strong id="goal-clear-title">清除目标</strong>
          <p id="goal-clear-description">
            清除后不再评估或自动继续，已有历史记录会保留供审计。可稍后重新设置目标。
          </p>
          {clearOpen ? errorAlert : null}
          <div className="ao-panel-actions">
            <button
              ref={cancelClearRef}
              type="button"
              className="ao-btn ao-btn--secondary"
              onClick={closeClearConfirm}
              disabled={action === 'clear'}
            >
              取消
            </button>
            <button
              type="button"
              className="ao-btn ao-btn--primary"
              onClick={() => void confirmClear()}
              disabled={action === 'clear'}
              aria-busy={action === 'clear' || undefined}
              data-testid="goal-clear-confirm"
            >
              {action === 'clear' ? '清除中…' : '确认清除'}
            </button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
