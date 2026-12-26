import { lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Transcript, Worker } from '../../api/types';
import type { InspectorProps } from '../contracts';
import { statusLabel } from '../../utils/format';
import { FileBrowser } from './FileBrowser';
import './inspector.css';

export type InspectorTab = 'files' | 'changes' | 'goal' | 'checkpoints';

const LazyChangesPane = lazy(() =>
  import('./ChangesPane').then((module) => ({ default: module.ChangesPane }))
);
const LazyGoalPanel = lazy(() =>
  import('../goals/GoalPanel').then((module) => ({ default: module.GoalPanel }))
);
const LazyCheckpointsPanel = lazy(() =>
  import('../checkpoints/CheckpointsPanel').then((module) => ({
    default: module.CheckpointsPanel
  }))
);

interface WorkerOption {
  key: string;
  worker: Worker;
}

const TABS: Array<{ value: InspectorTab; label: string }> = [
  { value: 'files', label: '文件' },
  { value: 'changes', label: 'Changes' },
  { value: 'goal', label: '目标' },
  { value: 'checkpoints', label: '检查点' }
];

function buildWorkerOptions(transcript: Transcript | null): WorkerOption[] {
  if (!transcript) return [];
  const candidates: Worker[] = [...(transcript.dispatches || []), ...(transcript.workers || [])];
  const byKey = new Map<string, WorkerOption>();

  for (const candidate of candidates) {
    if (!candidate) continue;
    const codeRunId = String(candidate.codeRunId || '').trim();
    if (!codeRunId) continue;
    const key = candidate.id || codeRunId;
    const existing = byKey.get(key);
    byKey.set(key, {
      key,
      worker: {
        ...(existing?.worker || {}),
        ...candidate,
        codeRunId
      }
    });
  }

  return Array.from(byKey.values());
}

function workerLabel(worker: Worker): string {
  const name = worker.agentName || worker.id || 'Worker';
  const branch = worker.branch ? ` · ${worker.branch}` : '';
  return `${name}${branch}`;
}

function InspectorPanelFallback() {
  return (
    <div className="ao-inspector__empty" role="status">
      <span>正在加载面板…</span>
    </div>
  );
}

export interface InspectorFocusRequest {
  codeRunId: string;
  tab?: InspectorTab;
  nonce: number;
}

interface InspectorLocalProps extends InspectorProps {
  onOpenWorkbench?: (codeRunId?: string) => void;
  focusRequest?: InspectorFocusRequest | null;
}

export function Inspector({ transcript, onOpenWorkbench, focusRequest }: InspectorLocalProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>(focusRequest?.tab || 'files');
  const [selectedWorkerKey, setSelectedWorkerKey] = useState('');
  const appliedFocusNonceRef = useRef(0);
  const tabRefs = useRef<Record<InspectorTab, HTMLButtonElement | null>>({
    files: null,
    changes: null,
    goal: null,
    checkpoints: null
  });

  const workerOptions = useMemo(() => buildWorkerOptions(transcript), [transcript]);

  useEffect(() => {
    if (!workerOptions.length) {
      if (selectedWorkerKey) setSelectedWorkerKey('');
      return;
    }
    if (!workerOptions.some((option) => option.key === selectedWorkerKey)) {
      setSelectedWorkerKey(workerOptions[0].key);
    }
  }, [selectedWorkerKey, workerOptions]);

  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === appliedFocusNonceRef.current) return;
    const codeRunId = String(focusRequest.codeRunId || '').trim();
    const match = codeRunId
      ? workerOptions.find((option) => String(option.worker.codeRunId || '') === codeRunId)
      : undefined;
    if (match) {
      appliedFocusNonceRef.current = focusRequest.nonce;
      setSelectedWorkerKey(match.key);
    } else if (!codeRunId) {
      appliedFocusNonceRef.current = focusRequest.nonce;
    }
    setActiveTab(focusRequest.tab || 'changes');
  }, [focusRequest, workerOptions]);

  const selectedOption =
    workerOptions.find((option) => option.key === selectedWorkerKey) || workerOptions[0] || null;
  const selectedWorker = selectedOption?.worker || null;
  const runId = String(transcript?.run?.id || '').trim();
  const isRunTab = activeTab === 'goal' || activeTab === 'checkpoints';

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = TABS.findIndex((tab) => tab.value === activeTab);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = TABS.length - 1;
    const nextTab = TABS[nextIndex].value;
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  }

  return (
    <aside
      className="ao-inspector"
      data-testid="inspector"
      data-active-tab={activeTab}
      aria-label="Inspector"
    >
      <header className="ao-inspector__head">
        <div className="ao-inspector__title">
          <span>Inspector</span>
          <div className="ao-inspector__title-actions">
            {selectedWorker?.codeRunId && onOpenWorkbench ? (
              <button
                type="button"
                className="ao-inspector__workbench"
                onClick={() => onOpenWorkbench(selectedWorker.codeRunId)}
                aria-label="打开工作台编辑器与终端"
                title="打开工作台编辑器与终端"
              >
                工作台
              </button>
            ) : null}
            {selectedWorker ? (
              <span className="ao-badge ao-badge--neutral">
                {statusLabel(selectedWorker.status)}
              </span>
            ) : null}
          </div>
        </div>
        <div className="ao-inspector__tabs" role="tablist" aria-label="Inspector 页签">
          {TABS.map((tab) => {
            const selected = activeTab === tab.value;
            return (
              <button
                key={tab.value}
                ref={(node) => {
                  tabRefs.current[tab.value] = node;
                }}
                id={`inspector-tab-${tab.value}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`inspector-panel-${tab.value}`}
                tabIndex={selected ? 0 : -1}
                className={`ao-inspector__tab${selected ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tab.value)}
                onKeyDown={handleTabKeyDown}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </header>

      {!isRunTab && selectedWorker && selectedWorker.codeRunId ? (
        <div className="ao-inspector__worker">
          {workerOptions.length > 1 ? (
            <select
              className="ao-worker-select"
              aria-label="选择 Worker"
              title={selectedOption ? workerLabel(selectedOption.worker) : undefined}
              value={selectedOption?.key || ''}
              onChange={(event) => setSelectedWorkerKey(event.target.value)}
            >
              {workerOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {workerLabel(option.worker)}
                </option>
              ))}
            </select>
          ) : (
            <div className="ao-worker-single" title={workerLabel(selectedWorker)}>
              <strong>{selectedWorker.agentName || selectedWorker.id || 'Worker'}</strong>
              {selectedWorker.branch ? <code>{selectedWorker.branch}</code> : null}
            </div>
          )}
          {workerOptions.length > 1 && selectedWorker.branch ? (
            <code className="ao-inspector__branch" title={selectedWorker.branch}>
              {selectedWorker.branch}
            </code>
          ) : null}
        </div>
      ) : null}

      {isRunTab ? (
        runId ? (
          <div
            className="ao-inspector__panel"
            id={`inspector-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`inspector-tab-${activeTab}`}
          >
            <Suspense fallback={<InspectorPanelFallback />}>
              {activeTab === 'goal' ? (
                <LazyGoalPanel
                  key={`goal:${runId}`}
                  runId={runId}
                  initialGoal={transcript?.run?.goal}
                />
              ) : (
                <LazyCheckpointsPanel key={`checkpoints:${runId}`} runId={runId} />
              )}
            </Suspense>
          </div>
        ) : (
          <div className="ao-inspector__empty" role="status" data-testid="inspector-empty">
            <span className="ao-empty-star" aria-hidden="true">
              ✦
            </span>
            <strong>选择运行后查看{activeTab === 'goal' ? '目标' : '检查点'}</strong>
            <p>选中一个运行后，可在这里管理完成标准与工作树快照。</p>
          </div>
        )
      ) : !selectedWorker || !selectedWorker.codeRunId ? (
        <div className="ao-inspector__empty" role="status" data-testid="inspector-empty">
          <span className="ao-empty-star" aria-hidden="true">
            ✦
          </span>
          <strong>Worker 启动后显示 worktree 文件</strong>
          <p>选择运行并等待 Worker 分配 codeRunId 后，可在这里查看文件、差异和审阅评论。</p>
        </div>
      ) : (
        <div
          className="ao-inspector__panel"
          id={`inspector-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`inspector-tab-${activeTab}`}
        >
          {activeTab === 'files' ? (
            <FileBrowser
              key={`files:${selectedOption?.key || selectedWorker.codeRunId}:${selectedWorker.codeRunId}`}
              codeRunId={selectedWorker.codeRunId}
            />
          ) : (
            <Suspense fallback={<InspectorPanelFallback />}>
              <LazyChangesPane
                key={`changes:${selectedOption?.key || selectedWorker.codeRunId}:${selectedWorker.codeRunId}`}
                codeRunId={selectedWorker.codeRunId}
                orchestrationRunId={transcript?.run?.id || ''}
                worker={selectedWorker}
              />
            </Suspense>
          )}
        </div>
      )}
    </aside>
  );
}
