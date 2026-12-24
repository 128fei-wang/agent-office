import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent
} from 'react';
import { parseUnifiedDiff, type DiffFile, type DiffRow } from './diffParser';
import './review.css';

export interface DiffSelection {
  file: string;
  line: number;
  lineEnd: number;
  side: 'new';
  lineContent: string;
  rowIds: number[];
  anchorRowId: number;
}

export interface DiffViewerProps {
  diffText: string;
  loading?: boolean;
  error?: string;
  truncated?: boolean;
  selection?: DiffSelection | null;
  onSelectionChange?: (selection: DiffSelection | null) => void;
  onRetry?: () => void;
}

const FILE_COLLAPSE_THRESHOLD = 300;
const FILE_PREVIEW_ROWS = 180;
const INITIAL_RENDER_BUDGET = 900;
const RENDER_BUDGET_STEP = 600;

interface VisibleFile {
  file: DiffFile;
  rows: DiffRow[];
  hiddenByBudget: number;
  fileFoldRemaining: number;
}

function rowNumberLabel(row: DiffRow): string {
  if (row.newLine != null) return `第 ${row.newLine} 行`;
  if (row.oldLine != null) return `原第 ${row.oldLine} 行`;
  return '差异行';
}

function rowPrefix(row: DiffRow): string {
  if (row.kind === 'add') return '+';
  if (row.kind === 'delete') return '-';
  return ' ';
}

export function DiffViewer({
  diffText,
  loading = false,
  error = '',
  truncated = false,
  selection = null,
  onSelectionChange,
  onRetry
}: DiffViewerProps) {
  const parsed = useMemo(() => parseUnifiedDiff(diffText), [diffText]);
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [renderBudget, setRenderBudget] = useState(INITIAL_RENDER_BUDGET);

  useEffect(() => {
    setExpandedFiles(new Set());
    setRenderBudget(INITIAL_RENDER_BUDGET);
  }, [diffText]);

  const visibleFiles = useMemo<VisibleFile[]>(() => {
    let remaining = renderBudget;
    return parsed.files.map((file) => {
      const expanded = expandedFiles.has(file.path);
      const folded = !expanded && file.rows.length > FILE_COLLAPSE_THRESHOLD;
      const fileLimit = folded ? FILE_PREVIEW_ROWS : file.rows.length;
      const allowed = Math.max(0, Math.min(fileLimit, remaining));
      const rows = file.rows.slice(0, allowed);
      const hiddenByBudget = Math.max(0, fileLimit - allowed);
      const fileFoldRemaining = folded ? file.rows.length - fileLimit : 0;
      remaining -= allowed;
      return { file, rows, hiddenByBudget, fileFoldRemaining };
    });
  }, [expandedFiles, parsed.files, renderBudget]);

  const selectedRowIds = useMemo(() => new Set(selection?.rowIds || []), [selection]);
  const parsedTruncated = truncated || parsed.truncated;
  const hasFiles = parsed.files.length > 0;

  function selectRow(file: DiffFile, row: DiffRow, extend: boolean): void {
    if (!onSelectionChange || row.newLine == null) return;

    let anchorId = row.id;
    if (extend && selection && selection.file === file.path) {
      const anchor = file.rows.find(
        (candidate) => candidate.id === selection.anchorRowId && candidate.newLine != null
      );
      if (anchor) anchorId = anchor.id;
    }

    const anchorIndex = file.rows.findIndex((candidate) => candidate.id === anchorId);
    const currentIndex = file.rows.findIndex((candidate) => candidate.id === row.id);
    if (anchorIndex < 0 || currentIndex < 0) return;

    const low = Math.min(anchorIndex, currentIndex);
    const high = Math.max(anchorIndex, currentIndex);
    const slice = file.rows.slice(low, high + 1);
    const newSideRows = slice.filter((candidate) => candidate.newLine != null);
    if (!newSideRows.length) return;

    const first = newSideRows[0];
    const last = newSideRows[newSideRows.length - 1];
    onSelectionChange({
      file: file.path,
      line: Number(first.newLine),
      lineEnd: Number(last.newLine),
      side: 'new',
      lineContent: slice
        .map((candidate) => {
          const number = candidate.newLine ?? candidate.oldLine ?? '';
          return `${number ? `${number} | ` : ''}${candidate.content}`;
        })
        .join('\n')
        .slice(0, 4000),
      rowIds: newSideRows.map((candidate) => candidate.id),
      anchorRowId: anchorId
    });
  }

  function handleRowClick(event: MouseEvent<HTMLDivElement>, file: DiffFile, row: DiffRow): void {
    selectRow(file, row, event.shiftKey);
  }

  function handleRowKeyDown(
    event: KeyboardEvent<HTMLDivElement>,
    file: DiffFile,
    row: DiffRow
  ): void {
    if (event.defaultPrevented) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    selectRow(file, row, event.shiftKey);
  }

  return (
    <div className="ao-diff" data-testid="diff-viewer" aria-busy={loading || undefined}>
      {loading ? (
        <div className="ao-diff__status ao-diff__status--loading" role="status">
          <span className="ao-spinner" aria-hidden="true" />
          {hasFiles ? '正在更新 diff，暂留当前内容…' : '正在加载 diff…'}
        </div>
      ) : null}

      {error ? (
        <div className="ao-diff__status ao-diff__status--error" role="alert">
          <span>{error}</span>
          {onRetry ? (
            <button type="button" className="ao-btn ao-btn--small" onClick={onRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      {parsedTruncated ? (
        <div className="ao-diff__status ao-diff__status--notice" role="status">
          diff 较大，已截断显示前部分内容。
        </div>
      ) : null}

      {!hasFiles && !loading && !error ? (
        <div className="ao-empty" data-testid="diff-empty">
          <strong>当前范围没有差异</strong>
          <span>切换其他范围，或等待 Worker 产生新的改动。</span>
        </div>
      ) : null}

      {hasFiles ? (
        <div className="ao-diff__files">
          {visibleFiles.map(({ file, rows, hiddenByBudget, fileFoldRemaining }) => {
            const maxLine = file.rows.reduce(
              (max, row) => Math.max(max, row.newLine ?? 0, row.oldLine ?? 0),
              0
            );
            const digits = Math.max(3, String(maxLine).length);
            const numStyle = { '--ao-diff-num-width': `${digits + 0.2}ch` } as CSSProperties;
            return (
              <section
                key={file.path || `file-${file.rows[0]?.id ?? 0}`}
                className="ao-diff-file"
                data-diff-file={file.path}
              >
                <header className="ao-diff-file__head">
                  <code title={file.path}>{file.path || '未知文件'}</code>
                  <span className="ao-diff-file__stat" aria-label="文件增删统计">
                    <span className="ao-diff-count ao-diff-count--add">+{file.additions}</span>
                    <span className="ao-diff-count ao-diff-count--del">-{file.deletions}</span>
                  </span>
                </header>

                {file.binary ? (
                  <div className="ao-diff-file__note">二进制文件，无文本差异可显示。</div>
                ) : file.rows.length === 0 ? (
                  <div className="ao-diff-file__note">此处没有文本行差异。</div>
                ) : (
                  <>
                    <div
                      className="ao-diff__scroll"
                      style={numStyle}
                      role="listbox"
                      aria-label={`${file.path || '文件'} 差异行`}
                      aria-multiselectable="true"
                    >
                      {rows.map((row) => {
                        const interactive = row.newLine != null && !!onSelectionChange;
                        const selected = selectedRowIds.has(row.id);
                        return (
                          <div
                            key={row.id}
                            className={`ao-diff-row is-${row.kind}${selected ? ' is-selected' : ''}`}
                            data-row-id={row.id}
                            data-line={row.newLine ?? undefined}
                            data-kind={row.kind}
                            role={interactive ? 'option' : 'presentation'}
                            aria-selected={interactive ? selected : undefined}
                            aria-label={
                              interactive
                                ? `${rowNumberLabel(row)}，${
                                    row.kind === 'add'
                                      ? '新增'
                                      : row.kind === 'delete'
                                        ? '删除'
                                        : '上下文'
                                  }：${row.content}`
                                : undefined
                            }
                            tabIndex={interactive ? 0 : undefined}
                            onClick={
                              interactive ? (event) => handleRowClick(event, file, row) : undefined
                            }
                            onKeyDown={
                              interactive
                                ? (event) => handleRowKeyDown(event, file, row)
                                : undefined
                            }
                          >
                            <span className="ao-diff-row__num" aria-hidden="true">
                              {row.newLine ?? ''}
                            </span>
                            <span className="ao-diff-row__sign" aria-hidden="true">
                              {rowPrefix(row)}
                            </span>
                            <span className="ao-diff-row__code">{row.content || ' '}</span>
                          </div>
                        );
                      })}
                    </div>

                    {fileFoldRemaining > 0 ? (
                      <button
                        type="button"
                        className="ao-diff-file__more"
                        onClick={() =>
                          setExpandedFiles((previous) => {
                            const next = new Set(previous);
                            next.add(file.path);
                            return next;
                          })
                        }
                      >
                        展开此文件的其余 {fileFoldRemaining} 行（共 {file.rows.length} 行）
                      </button>
                    ) : null}

                    {hiddenByBudget > 0 ? (
                      <div className="ao-diff-file__folded">
                        {rows.length > 0
                          ? `受渲染上限影响，当前再省略 ${hiddenByBudget} 行。`
                          : `受渲染上限影响，已折叠 ${hiddenByBudget} 行。`}
                      </div>
                    ) : null}
                  </>
                )}
              </section>
            );
          })}

          {visibleFiles.some((entry) => entry.hiddenByBudget > 0) ? (
            <button
              type="button"
              className="ao-diff__more"
              onClick={() => setRenderBudget((value) => value + RENDER_BUDGET_STEP)}
            >
              继续显示更多差异行
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
