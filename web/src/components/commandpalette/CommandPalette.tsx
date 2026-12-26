import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import type { RunSummary } from '../../api/types';
import { Modal } from '../modal/Modal';
import { buildCommandItems, filterCommandItems, type CommandPaletteItem } from './commandItems';
import {
  applyRecentCommands,
  loadRecentCommandIds,
  recordRecentCommandId,
  saveRecentCommandIds
} from './recentCommands';
import './commandpalette.css';

export interface CommandAction {
  id: string;
  label: string;
  keywords?: string[];
  hint?: string;
  group?: string;
  disabled?: boolean;
  run: () => void | Promise<void>;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  runs: RunSummary[];
  selectedRunId?: string;
  onSelectRun: (runId: string) => void | Promise<void>;
  actions?: CommandAction[];
  placeholder?: string;
}

interface CommandGroupEntry {
  item: CommandPaletteItem;
  index: number;
}

interface CommandGroup {
  name: string;
  entries: CommandGroupEntry[];
}

function groupCommandItems(items: CommandPaletteItem[]): CommandGroup[] {
  const groups: CommandGroup[] = [];
  const byName = new Map<string, CommandGroup>();

  items.forEach((item, index) => {
    let group = byName.get(item.group);
    if (!group) {
      group = { name: item.group, entries: [] };
      byName.set(item.group, group);
      groups.push(group);
    }
    group.entries.push({ item, index });
  });

  return groups;
}

function firstEnabledItem(items: CommandPaletteItem[]): CommandPaletteItem | null {
  return items.find((item) => !item.disabled) ?? null;
}

function firstEnabledIndex(items: CommandPaletteItem[]): number {
  return items.findIndex((item) => !item.disabled);
}

function SearchIcon() {
  return (
    <svg
      className="ao-command-palette-search-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.2 10.2 3.3 3.3" />
    </svg>
  );
}

export function CommandPalette({
  open,
  onClose,
  runs,
  selectedRunId,
  onSelectRun,
  actions = [],
  placeholder = '搜索视图、运行或命令…'
}: CommandPaletteProps) {
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const wasOpenRef = useRef(false);
  const executedRef = useRef(false);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentCommandIds());
  const recentIdsRef = useRef(recentIds);

  const allItems = useMemo(
    () => buildCommandItems(runs, actions, selectedRunId),
    [actions, runs, selectedRunId]
  );
  const searchItems = useMemo(
    () =>
      buildCommandItems(runs, actions, selectedRunId, {
        runLimit: Array.isArray(runs) ? runs.length : 0
      }),
    [actions, runs, selectedRunId]
  );
  const filteredItems = useMemo(() => {
    if (query.trim() === '') {
      return filterCommandItems(applyRecentCommands(allItems, recentIds), query);
    }
    return filterCommandItems(searchItems, query);
  }, [allItems, query, recentIds, searchItems]);
  const groups = useMemo(() => groupCommandItems(filteredItems), [filteredItems]);
  const allItemsRef = useRef(allItems);
  allItemsRef.current = allItems;

  const foundActiveIndex = activeId
    ? filteredItems.findIndex((item) => item.id === activeId && !item.disabled)
    : -1;
  const activeIndex = foundActiveIndex >= 0 ? foundActiveIndex : firstEnabledIndex(filteredItems);
  const activeItem = activeIndex >= 0 ? filteredItems[activeIndex] : null;
  const activeOptionId = activeIndex >= 0 ? `${baseId}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      executedRef.current = false;
      setQuery('');
      setActiveId(null);
      return;
    }

    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    executedRef.current = false;
    const storedRecentIds = loadRecentCommandIds();
    recentIdsRef.current = storedRecentIds;
    setRecentIds(storedRecentIds);
    setQuery('');
    setActiveId(
      firstEnabledItem(applyRecentCommands(allItemsRef.current, storedRecentIds))?.id ?? null
    );
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open, query]);

  function activateItem(item: CommandPaletteItem): void {
    if (item.disabled) return;
    if (item.id !== activeId) setActiveId(item.id);
  }

  function executeItem(item: CommandPaletteItem | null): void {
    if (!item || item.disabled || executedRef.current) return;
    if (item.kind === 'run' ? !item.runId : !item.action) return;

    executedRef.current = true;
    let result: void | Promise<void>;

    if (item.kind === 'run') {
      if (!item.runId) return;
      try {
        result = onSelectRun(item.runId);
      } catch {
        onClose();
        return;
      }
    } else {
      if (!item.action) return;
      const actionId = item.action.id;
      const nextRecentIds = recordRecentCommandId(recentIdsRef.current, actionId);
      recentIdsRef.current = nextRecentIds;
      setRecentIds(nextRecentIds);
      saveRecentCommandIds(nextRecentIds);
      try {
        result = item.action.run();
      } catch {
        onClose();
        return;
      }
    }

    void Promise.resolve(result).catch(() => undefined);
    onClose();
  }

  function handleQueryChange(event: ChangeEvent<HTMLInputElement>): void {
    const nextQuery = event.target.value;
    setQuery(nextQuery);
    const nextItems =
      nextQuery.trim() === ''
        ? filterCommandItems(applyRecentCommands(allItems, recentIds), nextQuery)
        : filterCommandItems(searchItems, nextQuery);
    setActiveId(firstEnabledItem(nextItems)?.id ?? null);
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter') {
      if (!activeItem) return;
      event.preventDefault();
      executeItem(activeItem);
      return;
    }

    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const enabledIndexes: number[] = [];
    filteredItems.forEach((item, index) => {
      if (!item.disabled) enabledIndexes.push(index);
    });
    if (!enabledIndexes.length) return;

    event.preventDefault();
    let nextIndex = enabledIndexes[0];

    if (event.key === 'End') {
      nextIndex = enabledIndexes[enabledIndexes.length - 1];
    } else if (event.key === 'ArrowDown') {
      const position = enabledIndexes.indexOf(activeIndex);
      nextIndex =
        position < 0 || position === enabledIndexes.length - 1
          ? enabledIndexes[0]
          : enabledIndexes[position + 1];
    } else if (event.key === 'ArrowUp') {
      const position = enabledIndexes.indexOf(activeIndex);
      nextIndex =
        position <= 0 ? enabledIndexes[enabledIndexes.length - 1] : enabledIndexes[position - 1];
    }

    setActiveId(filteredItems[nextIndex].id);
  }

  if (!open) return null;

  return (
    <Modal
      open
      onClose={onClose}
      label="命令面板"
      initialFocusRef={inputRef}
      overlayClassName="ao-command-palette-overlay"
      dialogClassName="ao-command-palette-dialog"
      overlayTestId="command-palette-overlay"
      testId="command-palette-dialog"
    >
      <div className="ao-command-palette" data-testid="command-palette">
        <div className="ao-command-palette-search">
          <SearchIcon />
          <input
            ref={inputRef}
            className="ao-command-palette-input"
            data-testid="command-palette-input"
            type="text"
            value={query}
            placeholder={placeholder}
            aria-label="搜索命令或运行"
            aria-controls={filteredItems.length ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            autoComplete="off"
            spellCheck={false}
            onChange={handleQueryChange}
            onKeyDown={handleInputKeyDown}
          />
        </div>

        <div
          id={listboxId}
          className="ao-command-palette-list"
          role="listbox"
          aria-label="运行与命令"
          data-testid="command-palette-list"
          hidden={!filteredItems.length}
        >
          {groups.map((group, groupIndex) => {
            const headingId = `${baseId}-group-${groupIndex}`;
            return (
              <div
                key={group.name}
                className="ao-command-palette-group"
                role="group"
                aria-labelledby={headingId}
              >
                <div
                  id={headingId}
                  className="ao-command-palette-group-label"
                  role="presentation"
                  data-testid="command-palette-group"
                >
                  {group.name}
                </div>
                {group.entries.map(({ item, index }) => {
                  const selected = index === activeIndex;
                  return (
                    <div
                      key={`${item.id}-${index}`}
                      ref={(element) => {
                        optionRefs.current[index] = element;
                      }}
                      id={`${baseId}-option-${index}`}
                      className={`ao-command-palette-item${selected ? ' is-active' : ''}${
                        item.disabled ? ' is-disabled' : ''
                      }`}
                      role="option"
                      aria-selected={selected}
                      aria-disabled={item.disabled || undefined}
                      data-testid="command-palette-item"
                      data-command-id={item.id}
                      onMouseEnter={() => activateItem(item)}
                      onMouseMove={() => activateItem(item)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => executeItem(item)}
                    >
                      <span className="ao-command-palette-label">{item.label}</span>
                      {item.hint ? (
                        <kbd className="ao-command-palette-hint">{item.hint}</kbd>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {!filteredItems.length ? (
          <div
            className="ao-command-palette-empty"
            data-testid="command-palette-empty"
            role="status"
          >
            没有匹配的运行或命令
          </div>
        ) : null}

        <div className="ao-command-palette-footer" aria-hidden="true">
          <span className="ao-command-palette-star">✦</span> 星辰记录过去，而我推倒重演。
          <span className="ao-kbd">⌘K</span>
          <span className="ao-kbd">Esc</span>
        </div>
      </div>
    </Modal>
  );
}
