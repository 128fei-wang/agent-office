import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Transcript } from '../../api/types';
import { Modal } from '../modal/Modal';
import { collectCodeRunOptions } from './codeRunOptions';
import { WorkbenchFilePanel } from './WorkbenchFilePanel';
import { WorkbenchTerminalPanel } from './WorkbenchTerminalPanel';
import './workbench.css';

export interface WorkbenchModalProps {
  open: boolean;
  onClose: () => void;
  transcript: Transcript | null;
  initialCodeRunId?: string;
}

type WorkbenchView = 'editor' | 'terminal';

const VIEWS: Array<{ value: WorkbenchView; label: string }> = [
  { value: 'editor', label: '编辑器' },
  { value: 'terminal', label: '终端' }
];

export function WorkbenchModal({
  open,
  onClose,
  transcript,
  initialCodeRunId = ''
}: WorkbenchModalProps) {
  const titleId = useId();
  const panelPrefix = useId();
  const [view, setView] = useState<WorkbenchView>('editor');
  const [selectedCodeRunId, setSelectedCodeRunId] = useState(initialCodeRunId);
  const tabRefs = useRef<Record<WorkbenchView, HTMLButtonElement | null>>({
    editor: null,
    terminal: null
  });
  const options = useMemo(() => collectCodeRunOptions(transcript), [transcript]);

  useEffect(() => {
    if (!open) return;
    if (initialCodeRunId && options.some((option) => option.codeRunId === initialCodeRunId)) {
      setSelectedCodeRunId(initialCodeRunId);
      return;
    }
    if (!options.some((option) => option.codeRunId === selectedCodeRunId)) {
      setSelectedCodeRunId(options[0]?.codeRunId || '');
    }
  }, [initialCodeRunId, open, options, selectedCodeRunId]);

  const selectedOption =
    options.find((option) => option.codeRunId === selectedCodeRunId) || options[0] || null;
  const activeCodeRunId = selectedOption?.codeRunId || '';

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = VIEWS.findIndex((item) => item.value === view);
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % VIEWS.length;
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + VIEWS.length) % VIEWS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = VIEWS.length - 1;
    const nextView = VIEWS[nextIndex].value;
    setView(nextView);
    tabRefs.current[nextView]?.focus();
  }

  const panelId = `${panelPrefix}-${view}-panel`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      dialogClassName="ao-modal--xl ao-workbench-modal"
      testId="workbench-modal"
    >
      <div className="ao-wb-shell">
        <header className="ao-wb-head">
          <div className="ao-wb-heading">
            <h2 id={titleId}>工作台</h2>
            <span>文件编辑与交互终端</span>
          </div>
          <button
            type="button"
            className="ao-modal-close"
            onClick={onClose}
            aria-label="关闭工作台"
            title="关闭工作台"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        {!selectedOption ? (
          <div className="ao-wb-empty-panel" role="status" data-testid="workbench-empty">
            <strong>当前运行还没有 code run</strong>
            <span>Worker 分配工作树后，可在这里打开文件并连接交互终端。</span>
          </div>
        ) : (
          <>
            <div className="ao-wb-toolbar">
              <label className="ao-wb-run-picker">
                <span>Code run</span>
                <select
                  aria-label="选择代码运行"
                  value={activeCodeRunId}
                  onChange={(event) => {
                    setSelectedCodeRunId(event.target.value);
                    setView('editor');
                  }}
                >
                  {options.map((option) => (
                    <option key={option.codeRunId} value={option.codeRunId}>
                      {option.label}
                      {option.branch ? ` · ${option.branch}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <div className="ao-wb-tabs" role="tablist" aria-label="工作台面板">
                {VIEWS.map((item) => {
                  const selected = view === item.value;
                  return (
                    <button
                      key={item.value}
                      ref={(node) => {
                        tabRefs.current[item.value] = node;
                      }}
                      id={`${panelPrefix}-${item.value}-tab`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`${panelPrefix}-${item.value}-panel`}
                      tabIndex={selected ? 0 : -1}
                      className={`ao-wb-tab${selected ? ' is-active' : ''}`}
                      onClick={() => setView(item.value)}
                      onKeyDown={handleTabKeyDown}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <code className="ao-wb-run-id" title={activeCodeRunId}>
                {activeCodeRunId}
              </code>
            </div>

            <div
              id={panelId}
              className="ao-wb-panel"
              role="tabpanel"
              aria-labelledby={`${panelPrefix}-${view}-tab`}
            >
              {view === 'editor' ? (
                <WorkbenchFilePanel key={`editor:${activeCodeRunId}`} codeRunId={activeCodeRunId} />
              ) : (
                <WorkbenchTerminalPanel
                  key={`terminal:${activeCodeRunId}`}
                  codeRunId={activeCodeRunId}
                />
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
