import type { StatusBarProps } from '../contracts';
import type { Dispatch, Transcript } from '../../api/types';
import {
  isNetworkErrorMessage,
  NETWORK_UNREACHABLE_MESSAGE,
  statusLabel
} from '../../utils/format';
import {
  getSystemPrefersDark,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference
} from '../../utils/theme';
import { runStatusText } from './statusMeta';
import { ThemeToggle } from './ThemeToggle';
import './shell.css';

const ACTIVE_WORKER_STATUSES = new Set([
  'running',
  'working',
  'waking',
  'starting',
  'dispatched',
  'queued'
]);

function formatVersion(version?: string): string {
  const value = String(version ?? '').trim();
  if (!value) return '';
  return value.toLowerCase().startsWith('v') ? value : `v${value}`;
}

function summarizeWorker(transcript: Transcript | null): { label: string; title: string } | null {
  const sources: Dispatch[][] = [];
  if (Array.isArray(transcript?.workers)) sources.push(transcript.workers);
  if (Array.isArray(transcript?.dispatches)) sources.push(transcript.dispatches);
  const workers = sources.find((source) => source.length > 0) ?? sources[0] ?? null;
  if (!workers || workers.length === 0) return null;

  const current =
    workers.find((worker) => ACTIVE_WORKER_STATUSES.has(String(worker.status ?? ''))) ??
    workers.find((worker) => worker.status === 'failed') ??
    workers[0];
  const name = String(current.agentName || current.id || 'worker').trim();
  const status = statusLabel(current.status);
  const extra = workers.length > 1 ? ` +${workers.length - 1}` : '';
  const title = workers
    .map((worker) => `${worker.agentName || worker.id || 'worker'}：${statusLabel(worker.status)}`)
    .join('；');

  return {
    label: `${name} · ${status}${extra}`,
    title
  };
}

interface StatusBarThemeProps {
  themePreference?: ThemePreference;
  resolvedTheme?: ResolvedTheme;
  onCycleTheme?: () => void;
}

const noop = () => {};

export function StatusBar(props: StatusBarProps & StatusBarThemeProps) {
  const { run, transcript, error } = props;
  const version = typeof window !== 'undefined' ? formatVersion(window.AGENT_OFFICE_VERSION) : '';
  const worker = summarizeWorker(transcript);
  const runStatus = run ? runStatusText(run) : '';
  const offline =
    Boolean(error) && (error === NETWORK_UNREACHABLE_MESSAGE || isNetworkErrorMessage(error));
  const themePreference = props.themePreference ?? 'system';
  const resolvedTheme =
    props.resolvedTheme ?? resolveTheme(themePreference, getSystemPrefersDark());

  const counts: Array<{ key: string; label: string; value: number }> = [];
  if (Array.isArray(transcript?.tasks)) {
    counts.push({ key: 'tasks', label: '任务', value: transcript.tasks.length });
  }
  if (Array.isArray(transcript?.dispatches)) {
    counts.push({ key: 'dispatches', label: '派发', value: transcript.dispatches.length });
  }
  if (Array.isArray(transcript?.workers)) {
    counts.push({ key: 'workers', label: 'Worker', value: transcript.workers.length });
  }

  return (
    <footer className="ao-statusbar" data-testid="workspace-statusbar" aria-label="工作区状态栏">
      {error && offline ? (
        <span
          className="ao-statusbar-connection is-error is-offline"
          title={error}
          data-testid="statusbar-offline"
        >
          <span className="ao-statusbar-dot is-danger" aria-hidden="true" />
          <span className="ao-statusbar-offline-text" role="status">
            离线 · 正在重连…
          </span>
        </span>
      ) : error ? (
        <span className="ao-statusbar-connection is-error" title={error}>
          <span className="ao-statusbar-dot is-danger" aria-hidden="true" />
          <span className="ao-statusbar-error" role="alert" title={error}>
            {error}
          </span>
        </span>
      ) : (
        <span
          className="ao-statusbar-connection"
          title="本地 bridge 已连接"
          data-testid="statusbar-connected"
        >
          <span className="ao-statusbar-dot is-success" aria-hidden="true" />
          <span>已连接</span>
        </span>
      )}

      <span className="ao-statusbar-divider" aria-hidden="true" />

      {run ? (
        <span className="ao-statusbar-run" title={`运行 ${run.id} · ${runStatus}`}>
          <code>{run.id}</code>
          <span className="ao-statusbar-sep" aria-hidden="true">
            ·
          </span>
          <span>{runStatus}</span>
        </span>
      ) : (
        <span className="ao-statusbar-run is-empty">未选择运行</span>
      )}

      {counts.length ? <span className="ao-statusbar-divider" aria-hidden="true" /> : null}

      {counts.map((count) => (
        <span
          className={`ao-statusbar-count is-${count.key} ao-statusbar-secondary`}
          key={count.key}
        >
          {count.label} <b>{count.value}</b>
        </span>
      ))}

      {worker ? (
        <span className="ao-statusbar-worker ao-statusbar-secondary" title={worker.title}>
          Worker <b>{worker.label}</b>
        </span>
      ) : null}

      <span className="ao-statusbar-spacer" />

      {version ? (
        <span className="ao-statusbar-version" title="当前版本">
          {version}
        </span>
      ) : null}

      <ThemeToggle
        preference={themePreference}
        resolvedTheme={resolvedTheme}
        onCycleTheme={props.onCycleTheme ?? noop}
      />
    </footer>
  );
}
