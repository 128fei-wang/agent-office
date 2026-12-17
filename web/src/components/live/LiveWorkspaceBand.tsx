import { useEffect, useMemo, useState } from 'react';
import type { LiveWorkspaceBandProps } from '../contracts';
import type { RunStreamStatus } from '../../utils/eventStream';
import { coordinatorStatusLabel, statusLabel } from '../../utils/format';
import {
  buildTaskActivity,
  computeActiveWork,
  computeTaskProgress,
  countOpenGates,
  findLatestActivity,
  formatAbsoluteTime,
  formatCompactDuration,
  formatElapsed,
  formatRelativeTime,
  selectSessionTimer,
  type ActivityItem
} from '../../utils/liveWorkspace';
import { useNow } from './useNow';
import './live.css';

const VISIBLE_HISTORY_LIMIT = 40;

interface SyncCopy {
  label: string;
  tone: 'live' | 'connecting' | 'reconnecting' | 'polling' | 'error';
}

function syncCopyFor(status: RunStreamStatus, hasError: boolean): SyncCopy {
  if (hasError && status !== 'live') return { label: '连接异常 · 轮询中', tone: 'error' };
  if (status === 'live') return { label: '实时同步', tone: 'live' };
  if (status === 'connecting') return { label: '正在连接', tone: 'connecting' };
  if (status === 'reconnecting') return { label: '重连中 · 轮询兜底', tone: 'reconnecting' };
  return { label: '轮询同步', tone: 'polling' };
}

function ActivityRow({ item, now }: { item: ActivityItem; now: number }) {
  const relative = formatRelativeTime(item.timeMs, now);
  const absolute = formatAbsoluteTime(item.timeMs);
  const showDuration =
    typeof item.durationMs === 'number' &&
    Number.isFinite(item.durationMs) &&
    (item.active || item.durationMs > 0);
  return (
    <li
      className={`ao-live-activity-item is-${item.tone}${item.active ? ' is-active' : ''}`}
      data-testid="live-activity-item"
      data-kind={item.kind}
    >
      <span className="ao-live-activity-dot" aria-hidden="true" />
      <span className="ao-live-activity-main">
        <span className="ao-live-activity-title">{item.title}</span>
        {item.detail ? <span className="ao-live-activity-detail">{item.detail}</span> : null}
        {item.snippet ? (
          <span
            className="ao-live-activity-snippet"
            data-testid="live-activity-snippet"
            title={item.snippet}
          >
            {item.snippet}
          </span>
        ) : null}
        {showDuration ? (
          <span className="ao-live-activity-duration">
            {item.active
              ? `已执行 ${formatElapsed(item.durationMs as number)}`
              : `耗时 ${formatCompactDuration(item.durationMs as number)}`}
          </span>
        ) : null}
      </span>
      <time
        className="ao-live-activity-time"
        dateTime={item.timestamp || undefined}
        title={absolute}
      >
        {item.active ? '进行中' : relative}
      </time>
    </li>
  );
}

export function LiveWorkspaceBand(props: LiveWorkspaceBandProps) {
  const { run, transcript, streamStatus, lastUpdatedAt, error } = props;
  const now = useNow(1000);
  const [feedOpen, setFeedOpen] = useState(false);
  const runId = run?.id ?? '';

  useEffect(() => {
    setFeedOpen(false);
  }, [runId]);

  const timer = useMemo(() => selectSessionTimer(run, now), [run, now]);
  const progress = useMemo(() => computeTaskProgress(transcript?.tasks), [transcript]);
  const activeWork = useMemo(() => computeActiveWork(transcript, now), [transcript, now]);
  const openGates = useMemo(() => countOpenGates(transcript?.gates), [transcript]);
  const activity = useMemo(() => buildTaskActivity(transcript, now), [transcript, now]);
  const latest = findLatestActivity(activity);
  const sync = syncCopyFor(streamStatus, Boolean(error));

  const updatedRelative = lastUpdatedAt > 0 ? formatRelativeTime(lastUpdatedAt, now) : '';
  const updatedTime = lastUpdatedAt > 0 ? formatAbsoluteTime(lastUpdatedAt) : '';
  const timerValue = timer ? formatElapsed(timer.elapsedMs) : '—';
  const timerTitle = timer
    ? `${timer.label}：自 ${formatAbsoluteTime(timer.startAtMs)} 起${
        timer.endAtMs !== null ? `，至 ${formatAbsoluteTime(timer.endAtMs)}` : ''
      }（${timer.anchor === 'session' ? '当前协调者会话' : '运行创建时间'}）`
    : '暂无可用的运行时间';

  const doneWidth = progress.total > 0 ? (progress.done / progress.total) * 100 : 0;
  const reviewWidth = progress.total > 0 ? (progress.review / progress.total) * 100 : 0;
  const failedWidth = progress.total > 0 ? (progress.failed / progress.total) * 100 : 0;
  const activeWidth = progress.total > 0 ? (progress.active / progress.total) * 100 : 0;

  const progressCounts =
    progress.total === 0
      ? '暂无任务'
      : [
          `完成 ${progress.done}/${progress.total}`,
          progress.review > 0 ? `待验收 ${progress.review}` : '',
          progress.failed > 0 ? `失败 ${progress.failed}` : '',
          progress.active > 0 ? `进行中 ${progress.active}` : '',
          progress.pending > 0 ? `待处理 ${progress.pending}` : ''
        ]
          .filter(Boolean)
          .join(' · ');
  const progressValueText =
    progress.total === 0
      ? '任务进度：暂无任务'
      : `任务进度 ${progress.percent}%：完成 ${progress.done}/${progress.total}${
          progress.review ? `，待验收 ${progress.review}` : ''
        }${progress.failed ? `，失败 ${progress.failed}` : ''}`;

  let currentTone: 'accent' | 'warning' | 'muted' = 'muted';
  let currentLabel = '当前状态';
  let currentText = '—';
  let currentTime = '';
  if (activeWork.length > 0) {
    const first = activeWork[0];
    const more = activeWork.length > 1 ? ` +${activeWork.length - 1}` : '';
    currentTone = 'accent';
    currentLabel =
      first.kind === 'coordinator'
        ? `协调者${coordinatorStatusLabel(first.status)}`
        : first.status === 'queued'
          ? 'Worker 排队中'
          : '正在执行';
    const action = first.actionTitle ? ` · ${first.actionTitle}` : '';
    currentText = `${first.label}${action}${first.taskTitle ? ` · ${first.taskTitle}` : ''}${more}`;
    if (first.elapsedMs !== null) currentTime = formatElapsed(first.elapsedMs);
  } else if (openGates > 0) {
    currentTone = 'warning';
    currentLabel = '等待你处理';
    currentText = `${openGates} 项 Gate`;
  } else if (run) {
    const rawStatus = String(run.status ?? '')
      .trim()
      .toLowerCase();
    const idleWhileRunning =
      rawStatus === 'running' && String(run.coordinatorStatus ?? '').toLowerCase() === 'idle';
    const settledRun =
      rawStatus === 'done' ||
      rawStatus === 'completed' ||
      rawStatus === 'failed' ||
      rawStatus === 'stopped';
    currentLabel = '当前状态';
    if (progress.review > 0 && !settledRun) {
      currentTone = 'warning';
      currentText = `待验收 ${progress.review} 项`;
    } else {
      currentText = idleWhileRunning ? '待命' : statusLabel(run.status);
    }
  }

  const latestTime = latest
    ? latest.active
      ? '进行中'
      : formatRelativeTime(latest.timeMs, now)
    : '';
  const visibleHistory = activity.history.slice(0, VISIBLE_HISTORY_LIMIT);
  const visibleCount = activity.live.length + visibleHistory.length;
  const panelSummary = [
    activity.live.length > 0 ? `进行中 ${activity.live.length}` : '',
    `共 ${activity.total} 条`,
    '实时更新'
  ]
    .filter(Boolean)
    .join(' · ');

  if (!run) {
    return (
      <section
        className="ao-live-band is-empty"
        data-testid="live-workspace-band"
        aria-label="工作区实时状态"
      >
        <div className="ao-live-row">
          <span className="ao-live-sync" data-status={sync.tone} data-testid="live-sync">
            <span className="ao-live-dot" aria-hidden="true" />
            <span data-testid="live-sync-label">{sync.label}</span>
          </span>
          <span className="ao-live-empty-text">
            未选择运行 · 会话计时、任务进度与任务动态会在选择运行后显示
          </span>
        </div>
      </section>
    );
  }

  return (
    <section className="ao-live-band" data-testid="live-workspace-band" aria-label="工作区实时状态">
      <div className="ao-live-row">
        <span
          className="ao-live-sync"
          data-status={sync.tone}
          data-testid="live-sync"
          title={error || '本地 bridge 实时事件流（断线时自动回退轮询）'}
        >
          <span className="ao-live-dot" aria-hidden="true" />
          <span data-testid="live-sync-label">{sync.label}</span>
          <span className="ao-live-updated" data-testid="live-updated" title={updatedTime}>
            {updatedRelative ? `更新于 ${updatedRelative}` : '等待更新'}
          </span>
        </span>

        <span className="ao-live-divider" aria-hidden="true" />

        <span
          className={`ao-live-metric ao-live-timer${timer?.live ? ' is-live' : ''}`}
          data-testid="live-session-timer"
        >
          <span className="ao-live-label">{timer?.label ?? '会话计时'}</span>
          <time
            className="ao-live-value ao-live-timer-value"
            data-testid="live-session-timer-value"
            title={timerTitle}
          >
            {timerValue}
          </time>
        </span>

        <span className="ao-live-divider" aria-hidden="true" />

        <span className="ao-live-progress" data-testid="live-task-progress">
          <span className="ao-live-progress-line">
            <span className="ao-live-label">任务进度</span>
            <strong className="ao-live-value" data-testid="live-progress-percent">
              {progress.percent}%
            </strong>
          </span>
          <span
            className="ao-live-progress-track"
            role="progressbar"
            aria-label="任务进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            aria-valuetext={progressValueText}
          >
            <span
              className="ao-live-progress-segment is-done"
              style={{ width: `${doneWidth}%` }}
              aria-hidden="true"
            />
            <span
              className="ao-live-progress-segment is-review"
              style={{ width: `${reviewWidth}%` }}
              aria-hidden="true"
            />
            <span
              className="ao-live-progress-segment is-failed"
              style={{ width: `${failedWidth}%` }}
              aria-hidden="true"
            />
            <span
              className="ao-live-progress-segment is-active"
              style={{ width: `${activeWidth}%` }}
              aria-hidden="true"
            />
          </span>
          <span className="ao-live-progress-counts" data-testid="live-progress-counts">
            {progressCounts}
          </span>
        </span>

        <span className="ao-live-divider" aria-hidden="true" />

        <span
          className={`ao-live-current is-${currentTone}`}
          data-testid="live-current-work"
          title={`${currentLabel}：${currentText}${
            activeWork[0]?.actionSnippet ? `（${activeWork[0].actionSnippet}）` : ''
          }${currentTime ? ` · 已执行 ${currentTime}` : ''}`}
        >
          <span className="ao-live-current-dot" aria-hidden="true" />
          <span className="ao-live-current-label">{currentLabel}</span>
          <span className="ao-live-current-text">{currentText}</span>
          {currentTime ? <span className="ao-live-value">{currentTime}</span> : null}
        </span>

        <span className="ao-live-spacer" />

        <span
          className={`ao-live-ticker${latest ? ` is-${latest.tone}` : ''}`}
          data-testid="live-latest-activity"
          title={
            latest
              ? `${latest.title}${latest.snippet ? `：${latest.snippet}` : ''}${
                  latest.detail ? ` · ${latest.detail}` : ''
                } · ${latest.active ? '进行中' : formatAbsoluteTime(latest.timeMs)}`
              : '暂无任务动态'
          }
        >
          <span className="ao-live-ticker-label">最新动态</span>
          {latest ? (
            <>
              <span className="ao-live-ticker-text">
                {latest.title}
                {latest.snippet
                  ? `：${latest.snippet}`
                  : latest.detail
                    ? ` · ${latest.detail}`
                    : ''}
              </span>
              <span className="ao-live-ticker-time">{latestTime}</span>
            </>
          ) : (
            <span className="ao-live-ticker-text is-empty">暂无动态</span>
          )}
        </span>

        <button
          type="button"
          className="ao-live-toggle"
          data-testid="live-activity-toggle"
          aria-expanded={feedOpen}
          aria-controls="ao-live-activity-panel"
          onClick={() => setFeedOpen((open) => !open)}
        >
          <span>任务动态</span>
          <span className="ao-live-badge">{activity.total}</span>
          <span className="ao-live-chevron" aria-hidden="true">
            {feedOpen ? '▴' : '▾'}
          </span>
        </button>
      </div>

      {feedOpen ? (
        <div
          className="ao-live-activity-panel"
          id="ao-live-activity-panel"
          data-testid="live-activity-panel"
        >
          <div className="ao-live-activity-head">
            <strong>任务动态</strong>
            <span data-testid="live-activity-summary">{panelSummary}</span>
          </div>
          {activity.live.length > 0 ? (
            <ul className="ao-live-activity-list is-live" aria-label="进行中的任务">
              {activity.live.map((item) => (
                <ActivityRow key={item.id} item={item} now={now} />
              ))}
            </ul>
          ) : null}
          {visibleHistory.length > 0 ? (
            <ol className="ao-live-activity-list" aria-label="最近任务动态">
              {visibleHistory.map((item) => (
                <ActivityRow key={item.id} item={item} now={now} />
              ))}
            </ol>
          ) : null}
          {visibleCount === 0 ? <p className="ao-live-activity-empty">暂无任务动态</p> : null}
          {activity.total > visibleCount ? (
            <p className="ao-live-activity-more">
              仅显示最近 {visibleCount} 条，共 {activity.total} 条动态
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
