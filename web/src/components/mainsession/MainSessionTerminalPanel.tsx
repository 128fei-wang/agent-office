import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { api } from '../../api/client';
import type { AgentSessionCommand, TerminalDescriptor } from '../../api/types';
import {
  appendTerminalOutput,
  calculateTerminalSize,
  decodeTerminalData,
  terminalErrorCode
} from '../code/terminalText';
import { Modal } from '../modal/Modal';
import {
  commandButtonLabel,
  composeCommandInput,
  formatTerminalError,
  isTerminalAlive,
  normalizeCommandsResponse,
  phaseTone,
  terminalPhaseLabel,
  validateTerminalInput,
  type TerminalPhase
} from './terminalPanelUtils';
import './terminalPanel.css';

export interface MainSessionTerminalPanelProps {
  open: boolean;
  sessionId: string;
  workspaceName?: string;
  readOnly?: boolean;
  onClose: () => void;
}

type CopyState = 'idle' | 'copying' | 'copied' | 'error';
type TerminalErrorOrigin = 'load' | 'start' | 'reconnect';

interface StartOperation {
  scope: number;
  sessionId: string;
  promise: Promise<TerminalDescriptor | null>;
}

interface CommandsMeta {
  source: string;
  configFile: string;
}

const LOST_TERMINAL_CODES = new Set([
  'terminal_lost',
  'terminal_not_found',
  'terminal_stopped',
  'terminal_exited'
]);

const TERMINAL_TRANSITION_PHASES = new Set<TerminalPhase>([
  'loading',
  'starting',
  'reconnecting',
  'stopping'
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstNonEmptyText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function resolveCommandsError(raw: unknown, fallback: string): string {
  const normalized = normalizeCommandsResponse(raw);
  if (normalized.errorMessage) return normalized.errorMessage;
  const firstMessage = normalized.errors.find(
    (item) => typeof item.message === 'string' && item.message.trim()
  )?.message;
  if (firstMessage?.trim()) return firstMessage.trim();
  const rawMessage = firstNonEmptyText(
    isRecord(raw) ? raw.message : '',
    isRecord(raw) ? raw.error : ''
  );
  return rawMessage || fallback || 'orca.yaml 配置无效';
}

async function writeClipboardText(text: string): Promise<void> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (clipboard && typeof clipboard.writeText === 'function') {
    await clipboard.writeText(text);
    return;
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    throw new Error('clipboard_unavailable');
  }

  const activeElement =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.className = 'ao-terminal-clipboard-proxy';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    if (!document.execCommand('copy')) throw new Error('copy_failed');
  } finally {
    textarea.remove();
    activeElement?.focus();
  }
}

export function MainSessionTerminalPanel({
  open,
  sessionId,
  workspaceName,
  readOnly = false,
  onClose
}: MainSessionTerminalPanelProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const inputId = `${baseId}-input`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const outputElementRef = useRef<HTMLPreElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const copySequenceRef = useRef(0);
  const copyOperationRef = useRef<object | null>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const readOnlyRef = useRef(Boolean(readOnly));
  const lifecycleRef = useRef(0);
  const pollRunRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const terminalRef = useRef<TerminalDescriptor | null>(null);
  const phaseRef = useRef<TerminalPhase>('loading');
  const cursorRef = useRef(0);
  const outputRef = useRef('');
  const startOperationRef = useRef<StartOperation | null>(null);
  const terminalLoadOperationRef = useRef<object | null>(null);
  const reconnectOperationRef = useRef<object | null>(null);
  const stopOperationRef = useRef<object | null>(null);
  const refreshOperationRef = useRef<object | null>(null);
  const commandsOperationRef = useRef<object | null>(null);
  const writeOperationRef = useRef<object | null>(null);
  const terminalErrorOriginRef = useRef<TerminalErrorOrigin | null>(null);

  const [commands, setCommands] = useState<AgentSessionCommand[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(true);
  const [commandsError, setCommandsError] = useState('');
  const [commandsMeta, setCommandsMeta] = useState<CommandsMeta>({
    source: '',
    configFile: ''
  });
  const [phase, setPhase] = useState<TerminalPhase>('loading');
  const [terminal, setTerminal] = useState<TerminalDescriptor | null>(null);
  const [output, setOutput] = useState('');
  const [terminalError, setTerminalError] = useState('');
  const [stopError, setStopError] = useState('');
  const [notice, setNotice] = useState('');
  const [commandError, setCommandError] = useState('');
  const [commandBusyId, setCommandBusyId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [inputError, setInputError] = useState('');
  const [stopConfirming, setStopConfirming] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copyState, setCopyState] = useState<CopyState>('idle');

  openRef.current = open;
  sessionIdRef.current = sessionId;
  readOnlyRef.current = Boolean(readOnly);
  if (terminalRef.current !== terminal) terminalRef.current = terminal;
  phaseRef.current = phase;

  const setPhaseValue = useCallback((next: TerminalPhase): void => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearCopyTimer = useCallback((): void => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const cancelPolling = useCallback((): void => {
    pollRunRef.current += 1;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const isScopeLive = useCallback((scope: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      lifecycleRef.current === scope
    );
  }, []);

  const beginPolling = useCallback(
    (targetSessionId: string, scope: number, terminalId: string): void => {
      cancelPolling();
      const runToken = pollRunRef.current;
      let inFlight = false;

      const isCancelled = (): boolean => {
        return (
          !isScopeLive(scope, targetSessionId) ||
          pollRunRef.current !== runToken ||
          terminalRef.current?.id !== terminalId
        );
      };

      const schedule = (delay: number): void => {
        if (isCancelled()) return;
        pollTimerRef.current = window.setTimeout(() => {
          pollTimerRef.current = null;
          void poll();
        }, delay);
      };

      async function poll(): Promise<void> {
        if (isCancelled() || inFlight || stopOperationRef.current) return;
        inFlight = true;
        try {
          const response = await api.readAgentSessionTerminal(targetSessionId, {
            cursor: cursorRef.current,
            wait: 10,
            terminalId
          });
          inFlight = false;
          if (isCancelled()) return;
          if (!response || response.ok === false || !response.terminal) {
            throw response && response.ok === false
              ? response
              : new Error('读取终端输出失败，请重试');
          }

          const chunk = response.terminal;
          const nextCursor = Number(chunk.cursor);
          if (Number.isFinite(nextCursor)) {
            cursorRef.current = Math.max(0, nextCursor);
          }

          let nextOutput = outputRef.current;
          if (chunk.reset) nextOutput = '';
          if (typeof chunk.data === 'string' && chunk.data) {
            nextOutput = appendTerminalOutput(nextOutput, decodeTerminalData(chunk.data));
          }
          outputRef.current = nextOutput;
          setOutput(nextOutput);

          const previous = terminalRef.current;
          if (previous && previous.id === terminalId) {
            const nextAlive = isTerminalAlive(chunk);
            const changed =
              previous.alive !== nextAlive ||
              (chunk.exitCode !== undefined && previous.exitCode !== chunk.exitCode) ||
              (chunk.cols !== undefined && previous.cols !== chunk.cols) ||
              (chunk.rows !== undefined && previous.rows !== chunk.rows) ||
              (chunk.shell !== undefined && previous.shell !== chunk.shell) ||
              (chunk.cwd !== undefined && previous.cwd !== chunk.cwd);
            if (changed) {
              const nextTerminal: TerminalDescriptor = {
                ...previous,
                alive: nextAlive,
                ...(chunk.exitCode !== undefined ? { exitCode: chunk.exitCode } : {}),
                ...(chunk.cols !== undefined ? { cols: chunk.cols } : {}),
                ...(chunk.rows !== undefined ? { rows: chunk.rows } : {}),
                ...(chunk.shell !== undefined ? { shell: chunk.shell } : {}),
                ...(chunk.cwd !== undefined ? { cwd: chunk.cwd } : {})
              };
              terminalRef.current = nextTerminal;
              setTerminal(nextTerminal);
            }
          }

          setTerminalError('');
          terminalErrorOriginRef.current = null;

          if (!isTerminalAlive(chunk)) {
            if (chunk.data) {
              schedule(0);
              return;
            }
            setPhaseValue('stopped');
            setNotice('终端进程已退出');
            setStopConfirming(false);
            return;
          }

          if (phaseRef.current !== 'stopping') setPhaseValue('running');
          schedule(chunk.data ? 0 : 150);
        } catch (error: unknown) {
          inFlight = false;
          if (isCancelled()) return;
          const code = terminalErrorCode(error);
          const nextPhase: TerminalPhase =
            code === 'terminal_unsupported' ||
            code === 'session_archived' ||
            code === 'workspace_required' ||
            code === 'workspace_missing' ||
            code === 'bad_op'
              ? 'error'
              : 'disconnected';
          setTerminalError(formatTerminalError(error, '读取终端输出失败，请重试'));
          terminalErrorOriginRef.current = 'reconnect';
          setNotice('');
          setStopConfirming(false);
          setPhaseValue(nextPhase);
        }
      }

      void poll();
    },
    [cancelPolling, isScopeLive, setPhaseValue]
  );

  const loadCommands = useCallback(
    async (targetSessionId: string, scope: number): Promise<void> => {
      if (!isScopeLive(scope, targetSessionId)) return;
      if (commandsOperationRef.current) return;
      const operation = {};
      commandsOperationRef.current = operation;
      setCommands([]);
      setCommandsLoading(true);
      setCommandsError('');

      try {
        const raw = await api.getAgentSessionCommands(targetSessionId);
        if (!isScopeLive(scope, targetSessionId)) return;
        const normalized = normalizeCommandsResponse(raw);
        setCommandsMeta({
          source: normalized.source,
          configFile: normalized.configFile
        });

        const responseFailed = isRecord(raw) && raw.ok === false;
        const configInvalid = Boolean(normalized.errorMessage) || normalized.errors.length > 0;
        if (responseFailed || configInvalid) {
          setCommands([]);
          setCommandsError(
            resolveCommandsError(
              raw,
              responseFailed ? '加载 orca.yaml 命令失败，请重试' : 'orca.yaml 配置无效'
            )
          );
          return;
        }

        setCommands(normalized.commands);
        setCommandsError('');
      } catch (error: unknown) {
        if (!isScopeLive(scope, targetSessionId)) return;
        setCommands([]);
        setCommandsError(formatTerminalError(error, '加载 orca.yaml 命令失败，请重试'));
      } finally {
        if (commandsOperationRef.current === operation) {
          commandsOperationRef.current = null;
        }
        if (isScopeLive(scope, targetSessionId)) setCommandsLoading(false);
      }
    },
    [isScopeLive]
  );

  const startTerminalInternal = useCallback(
    async (targetSessionId: string, scope: number): Promise<TerminalDescriptor | null> => {
      if (!isScopeLive(scope, targetSessionId) || readOnlyRef.current) return null;
      const existing = startOperationRef.current;
      if (existing && existing.scope === scope && existing.sessionId === targetSessionId) {
        return existing.promise;
      }

      const execute = async (): Promise<TerminalDescriptor | null> => {
        if (!isScopeLive(scope, targetSessionId) || readOnlyRef.current) return null;
        cancelPolling();
        setPhaseValue('starting');
        setTerminalError('');
        setStopError('');
        setNotice('');
        setStopConfirming(false);
        terminalErrorOriginRef.current = null;

        const container = containerRef.current;
        const size = calculateTerminalSize(
          container?.clientWidth || 0,
          container?.clientHeight || 0
        );

        try {
          const response = await api.startAgentSessionTerminal(targetSessionId, {
            cols: size.cols,
            rows: size.rows
          });
          if (!isScopeLive(scope, targetSessionId)) return null;
          if (!response || response.ok === false || !response.terminal?.id) {
            throw response && response.ok === false ? response : new Error('终端启动失败，请重试');
          }

          const nextTerminal = response.terminal;
          terminalRef.current = nextTerminal;
          setTerminal(nextTerminal);
          cursorRef.current = 0;
          outputRef.current = '';
          setOutput('');
          const alive = isTerminalAlive(nextTerminal);
          setPhaseValue(alive ? 'running' : 'stopped');
          if (alive) {
            setNotice('');
            beginPolling(targetSessionId, scope, nextTerminal.id);
          } else {
            setNotice('终端进程已退出');
          }
          return nextTerminal;
        } catch (error: unknown) {
          if (!isScopeLive(scope, targetSessionId)) return null;
          cancelPolling();
          terminalRef.current = null;
          setTerminal(null);
          setTerminalError(formatTerminalError(error, '终端启动失败，请重试'));
          terminalErrorOriginRef.current = 'start';
          setPhaseValue('error');
          return null;
        }
      };

      const promise = execute().finally(() => {
        if (startOperationRef.current?.promise === promise) {
          startOperationRef.current = null;
        }
      });
      startOperationRef.current = {
        scope,
        sessionId: targetSessionId,
        promise
      };
      return promise;
    },
    [beginPolling, cancelPolling, isScopeLive, setPhaseValue]
  );

  const loadTerminal = useCallback(
    async (targetSessionId: string, scope: number): Promise<void> => {
      if (!isScopeLive(scope, targetSessionId)) return;
      if (terminalLoadOperationRef.current) return;
      const operation = {};
      terminalLoadOperationRef.current = operation;
      cancelPolling();
      terminalRef.current = null;
      setTerminal(null);
      cursorRef.current = 0;
      outputRef.current = '';
      setOutput('');
      setTerminalError('');
      setStopError('');
      setNotice('');
      setStopConfirming(false);
      terminalErrorOriginRef.current = 'load';
      setPhaseValue('loading');

      try {
        const listed = await api.listAgentSessionTerminals(targetSessionId);
        if (!isScopeLive(scope, targetSessionId)) return;
        if (!listed || listed.ok === false) {
          throw listed && listed.ok === false ? listed : new Error('加载终端列表失败，请重试');
        }

        const rows = Array.isArray(listed.terminals)
          ? listed.terminals.filter(
              (item): item is TerminalDescriptor =>
                isRecord(item) && typeof item.id === 'string' && Boolean(item.id.trim())
            )
          : [];
        const candidate = [...rows].reverse().find((item) => isTerminalAlive(item));

        if (!candidate) {
          setPhaseValue('idle');
          if (readOnlyRef.current) {
            terminalErrorOriginRef.current = null;
            return;
          }
          await startTerminalInternal(targetSessionId, scope);
          return;
        }

        setPhaseValue('reconnecting');
        const attached = await api.attachAgentSessionTerminal(targetSessionId, candidate.id);
        if (!isScopeLive(scope, targetSessionId)) return;
        if (!attached || attached.ok === false || !attached.terminal?.id) {
          throw attached && attached.ok === false ? attached : new Error('连接终端失败，请重试');
        }

        const nextTerminal = attached.terminal;
        terminalRef.current = nextTerminal;
        setTerminal(nextTerminal);
        cursorRef.current = 0;
        outputRef.current = '';
        setOutput('');
        terminalErrorOriginRef.current = null;
        const alive = isTerminalAlive(nextTerminal);
        setPhaseValue(alive ? 'running' : 'stopped');
        if (alive) {
          beginPolling(targetSessionId, scope, nextTerminal.id);
        } else {
          setNotice('终端进程已退出');
        }
      } catch (error: unknown) {
        if (!isScopeLive(scope, targetSessionId)) return;
        cancelPolling();
        terminalRef.current = null;
        setTerminal(null);
        setTerminalError(formatTerminalError(error, '加载终端失败，请重试'));
        terminalErrorOriginRef.current = 'load';
        setPhaseValue('error');
      } finally {
        if (terminalLoadOperationRef.current === operation) {
          terminalLoadOperationRef.current = null;
        }
      }
    },
    [beginPolling, cancelPolling, isScopeLive, setPhaseValue, startTerminalInternal]
  );

  const loadAll = useCallback(
    async (targetSessionId: string, mode: 'initial' | 'refresh'): Promise<void> => {
      if (mode === 'refresh' && refreshOperationRef.current) return;
      const scope = lifecycleRef.current + 1;
      lifecycleRef.current = scope;
      cancelPolling();
      startOperationRef.current = null;
      terminalLoadOperationRef.current = null;
      reconnectOperationRef.current = null;
      stopOperationRef.current = null;
      commandsOperationRef.current = null;
      writeOperationRef.current = null;
      terminalErrorOriginRef.current = null;

      const refreshOperation = mode === 'refresh' ? {} : null;
      if (refreshOperation) refreshOperationRef.current = refreshOperation;
      setRefreshing(mode === 'refresh');
      setCommands([]);
      setCommandsLoading(true);
      setCommandsError('');
      setCommandsMeta({ source: '', configFile: '' });
      setCommandError('');
      setCommandBusyId(null);
      setSending(false);
      setStopError('');
      setNotice('');
      setStopConfirming(false);
      setInputError('');
      setCopyState('idle');
      copySequenceRef.current += 1;
      copyOperationRef.current = null;
      clearCopyTimer();
      if (mode === 'initial') {
        setInput('');
      }

      if (!targetSessionId) {
        setCommandsLoading(false);
        setCommandsError('未选择主会话，无法加载运行命令');
        terminalRef.current = null;
        setTerminal(null);
        setTerminalError('未选择主会话，无法打开终端');
        terminalErrorOriginRef.current = 'load';
        setPhaseValue('error');
        setRefreshing(false);
        if (refreshOperationRef.current === refreshOperation) {
          refreshOperationRef.current = null;
        }
        return;
      }

      try {
        await Promise.allSettled([
          loadCommands(targetSessionId, scope),
          loadTerminal(targetSessionId, scope)
        ]);
      } finally {
        if (isScopeLive(scope, targetSessionId)) {
          setRefreshing(false);
          if (refreshOperationRef.current === refreshOperation) {
            refreshOperationRef.current = null;
          }
        }
      }
    },
    [cancelPolling, clearCopyTimer, isScopeLive, loadCommands, loadTerminal, setPhaseValue]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      lifecycleRef.current += 1;
      cancelPolling();
      startOperationRef.current = null;
      terminalLoadOperationRef.current = null;
      reconnectOperationRef.current = null;
      stopOperationRef.current = null;
      refreshOperationRef.current = null;
      commandsOperationRef.current = null;
      writeOperationRef.current = null;
      copySequenceRef.current += 1;
      copyOperationRef.current = null;
      clearCopyTimer();
    };
  }, [cancelPolling, clearCopyTimer]);

  useEffect(() => {
    if (!open) return;
    void loadAll(sessionId, 'initial');
    return () => {
      lifecycleRef.current += 1;
      cancelPolling();
      startOperationRef.current = null;
      terminalLoadOperationRef.current = null;
      reconnectOperationRef.current = null;
      stopOperationRef.current = null;
      refreshOperationRef.current = null;
      commandsOperationRef.current = null;
      writeOperationRef.current = null;
      copySequenceRef.current += 1;
      copyOperationRef.current = null;
      clearCopyTimer();
    };
  }, [cancelPolling, clearCopyTimer, loadAll, open, sessionId]);

  useEffect(() => {
    const element = outputElementRef.current;
    if (!element) return;
    const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
    const nearBottom = distanceFromBottom <= 48;
    const smallOutput =
      element.clientHeight <= 0 || element.scrollHeight <= element.clientHeight + 48;
    if (nearBottom || smallOutput) {
      element.scrollTop = element.scrollHeight;
    }
  }, [output]);

  const terminalTransition = TERMINAL_TRANSITION_PHASES.has(phase);
  const writeBusy = sending || commandBusyId !== null;

  const ensureTerminalRunning = useCallback(
    async (targetSessionId: string, scope: number): Promise<TerminalDescriptor | null> => {
      if (!isScopeLive(scope, targetSessionId) || readOnlyRef.current) return null;
      const active = terminalRef.current;
      if (active?.id && isTerminalAlive(active) && phaseRef.current === 'running') {
        return active;
      }
      return startTerminalInternal(targetSessionId, scope);
    },
    [isScopeLive, startTerminalInternal]
  );

  function handleClose(): void {
    onClose();
    lifecycleRef.current += 1;
    cancelPolling();
    startOperationRef.current = null;
    terminalLoadOperationRef.current = null;
    reconnectOperationRef.current = null;
    stopOperationRef.current = null;
    refreshOperationRef.current = null;
    commandsOperationRef.current = null;
    writeOperationRef.current = null;
    copySequenceRef.current += 1;
    copyOperationRef.current = null;
    clearCopyTimer();
  }

  function handleRefresh(): void {
    const targetSessionId = sessionIdRef.current;
    if (!targetSessionId || refreshOperationRef.current || terminalTransition) return;
    void loadAll(targetSessionId, 'refresh');
  }

  function handleCommandsRetry(): void {
    const targetSessionId = sessionIdRef.current;
    if (!targetSessionId || commandsLoading) return;
    void loadCommands(targetSessionId, lifecycleRef.current);
  }

  function handleStart(): void {
    if (readOnlyRef.current) return;
    const targetSessionId = sessionIdRef.current;
    if (!targetSessionId) return;
    void startTerminalInternal(targetSessionId, lifecycleRef.current);
  }

  async function handleReconnect(): Promise<void> {
    const targetSessionId = sessionIdRef.current;
    const scope = lifecycleRef.current;
    const active = terminalRef.current;
    if (
      !targetSessionId ||
      !active?.id ||
      reconnectOperationRef.current ||
      stopOperationRef.current
    ) {
      return;
    }

    const operation = {};
    reconnectOperationRef.current = operation;
    cancelPolling();
    setPhaseValue('reconnecting');
    setTerminalError('');
    setStopError('');
    setNotice('');
    setStopConfirming(false);
    terminalErrorOriginRef.current = null;

    try {
      const attached = await api.attachAgentSessionTerminal(targetSessionId, active.id);
      if (!isScopeLive(scope, targetSessionId)) return;
      if (!attached || attached.ok === false || !attached.terminal?.id) {
        throw attached && attached.ok === false ? attached : new Error('重新连接终端失败，请重试');
      }

      const nextTerminal = attached.terminal;
      terminalRef.current = nextTerminal;
      setTerminal(nextTerminal);
      cursorRef.current = 0;
      outputRef.current = '';
      setOutput('');
      const alive = isTerminalAlive(nextTerminal);
      setPhaseValue(alive ? 'running' : 'stopped');
      if (alive) {
        setNotice('已重新连接');
        beginPolling(targetSessionId, scope, nextTerminal.id);
      } else {
        setNotice('终端进程已退出');
      }
    } catch (error: unknown) {
      if (!isScopeLive(scope, targetSessionId)) return;
      setTerminalError(formatTerminalError(error, '重新连接终端失败，请重试'));
      terminalErrorOriginRef.current = 'reconnect';
      setPhaseValue('error');
    } finally {
      if (reconnectOperationRef.current === operation) {
        reconnectOperationRef.current = null;
      }
    }
  }

  function handleTerminalRetry(): void {
    const targetSessionId = sessionIdRef.current;
    if (!targetSessionId || terminalTransition) return;
    const scope = lifecycleRef.current;
    if (terminalErrorOriginRef.current === 'load') {
      void loadTerminal(targetSessionId, scope);
      return;
    }
    if (terminalRef.current?.id) {
      void handleReconnect();
      return;
    }
    void startTerminalInternal(targetSessionId, scope);
  }

  function requestStop(): void {
    const active = terminalRef.current;
    if (
      readOnlyRef.current ||
      !active?.id ||
      !isTerminalAlive(active) ||
      stopOperationRef.current ||
      phaseRef.current !== 'running'
    ) {
      return;
    }
    setStopError('');
    setStopConfirming(true);
  }

  function cancelStop(): void {
    if (stopOperationRef.current) return;
    setStopConfirming(false);
    setStopError('');
  }

  async function confirmStop(): Promise<void> {
    const targetSessionId = sessionIdRef.current;
    const scope = lifecycleRef.current;
    const active = terminalRef.current;
    if (readOnlyRef.current || !targetSessionId || !active?.id || stopOperationRef.current) {
      return;
    }

    const operation = {};
    stopOperationRef.current = operation;
    cancelPolling();
    setPhaseValue('stopping');
    setStopError('');
    setNotice('');

    try {
      const response = await api.stopAgentSessionTerminal(targetSessionId, active.id);
      if (!isScopeLive(scope, targetSessionId)) return;
      if (!response || response.ok === false) {
        throw response && response.ok === false ? response : new Error('停止终端失败，请重试');
      }
      if (response.alive === true || response.stopped === false) {
        throw {
          code: 'stop_unconfirmed',
          message: '停止未能确认，终端可能仍在运行，请重试'
        };
      }

      const stoppedTerminal: TerminalDescriptor = {
        ...active,
        alive: false,
        status: 'stopped'
      };
      terminalRef.current = stoppedTerminal;
      setTerminal(stoppedTerminal);
      terminalErrorOriginRef.current = null;
      setStopConfirming(false);
      setStopError('');
      setTerminalError('');
      setNotice('终端已停止');
      setPhaseValue('stopped');
    } catch (error: unknown) {
      if (!isScopeLive(scope, targetSessionId)) return;
      setStopError(formatTerminalError(error, '停止终端失败，请重试'));
      if (stopOperationRef.current === operation) {
        stopOperationRef.current = null;
      }
      if (isTerminalAlive(terminalRef.current)) {
        setPhaseValue('running');
        beginPolling(targetSessionId, scope, active.id);
      } else {
        setPhaseValue('disconnected');
      }
    } finally {
      if (stopOperationRef.current === operation) {
        stopOperationRef.current = null;
      }
    }
  }

  async function runCommand(command: AgentSessionCommand): Promise<void> {
    if (readOnlyRef.current || writeOperationRef.current || !command.command.trim()) {
      return;
    }
    const targetSessionId = sessionIdRef.current;
    if (!targetSessionId) return;

    const scope = lifecycleRef.current;
    const operation = {};
    writeOperationRef.current = operation;
    setCommandBusyId(command.id);
    setCommandError('');
    setInputError('');
    setStopError('');
    setNotice('');

    try {
      const active = await ensureTerminalRunning(targetSessionId, scope);
      if (!isScopeLive(scope, targetSessionId) || !active?.id) return;

      const response = await api.writeAgentSessionTerminal(
        targetSessionId,
        active.id,
        composeCommandInput(command.command)
      );
      if (!isScopeLive(scope, targetSessionId)) return;
      if (response && response.ok === false) throw response;
      setCommandError('');
    } catch (error: unknown) {
      if (!isScopeLive(scope, targetSessionId)) return;
      const message = formatTerminalError(error, '写入终端失败，请重试');
      setCommandError(message);
      if (LOST_TERMINAL_CODES.has(terminalErrorCode(error))) {
        cancelPolling();
        setTerminalError(message);
        terminalErrorOriginRef.current = 'reconnect';
        setPhaseValue('disconnected');
      }
    } finally {
      if (writeOperationRef.current === operation) {
        writeOperationRef.current = null;
      }
      if (isScopeLive(scope, targetSessionId)) {
        setCommandBusyId(null);
      }
    }
  }

  async function submitInput(): Promise<void> {
    if (readOnlyRef.current || writeOperationRef.current) return;
    if (validateTerminalInput(input)) return;
    const targetSessionId = sessionIdRef.current;
    if (!targetSessionId) return;

    const rawInput = input;
    const scope = lifecycleRef.current;
    const operation = {};
    writeOperationRef.current = operation;
    setSending(true);
    setInputError('');
    setStopError('');
    setNotice('');

    try {
      const active = await ensureTerminalRunning(targetSessionId, scope);
      if (!isScopeLive(scope, targetSessionId)) return;
      if (!active?.id) {
        setInputError('终端尚未启动，请重试');
        return;
      }

      const response = await api.writeAgentSessionTerminal(
        targetSessionId,
        active.id,
        `${rawInput}\n`
      );
      if (!isScopeLive(scope, targetSessionId)) return;
      if (response && response.ok === false) throw response;
      setInput('');
      setInputError('');
    } catch (error: unknown) {
      if (!isScopeLive(scope, targetSessionId)) return;
      const message = formatTerminalError(error, '发送终端输入失败，请重试');
      setInputError(message);
      if (LOST_TERMINAL_CODES.has(terminalErrorCode(error))) {
        cancelPolling();
        setTerminalError(message);
        terminalErrorOriginRef.current = 'reconnect';
        setPhaseValue('disconnected');
      }
    } finally {
      if (writeOperationRef.current === operation) {
        writeOperationRef.current = null;
      }
      if (isScopeLive(scope, targetSessionId)) {
        setSending(false);
      }
    }
  }

  function handleInputSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submitInput();
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void submitInput();
  }

  async function handleCopy(): Promise<void> {
    if (!outputRef.current || copyOperationRef.current) return;
    clearCopyTimer();
    const sequence = copySequenceRef.current + 1;
    copySequenceRef.current = sequence;
    const scope = lifecycleRef.current;
    const operation = {};
    copyOperationRef.current = operation;
    setCopyState('copying');
    let scheduleReset = false;
    try {
      await writeClipboardText(outputRef.current);
      if (
        !mountedRef.current ||
        !openRef.current ||
        lifecycleRef.current !== scope ||
        copySequenceRef.current !== sequence
      ) {
        return;
      }
      setCopyState('copied');
      scheduleReset = true;
    } catch {
      if (
        !mountedRef.current ||
        !openRef.current ||
        lifecycleRef.current !== scope ||
        copySequenceRef.current !== sequence
      ) {
        return;
      }
      setCopyState('error');
      scheduleReset = true;
    } finally {
      if (copyOperationRef.current === operation) {
        copyOperationRef.current = null;
      }
    }
    if (!scheduleReset) return;
    clearCopyTimer();
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current && copySequenceRef.current === sequence) {
        setCopyState('idle');
      }
    }, 1800);
  }

  if (!open) return null;

  const alive = isTerminalAlive(terminal);
  const inputLocked =
    sending ||
    commandBusyId !== null ||
    phase === 'loading' ||
    phase === 'starting' ||
    phase === 'reconnecting' ||
    phase === 'stopping' ||
    phase === 'disconnected';
  const commandsLocked = commandsLoading || writeBusy || terminalTransition || readOnly;
  const showStartButton =
    !readOnly &&
    (phase === 'starting' || phase === 'idle' || phase === 'stopped' || phase === 'error');
  const showReconnect =
    Boolean(terminal?.id) &&
    (alive || phase === 'disconnected' || phase === 'error' || phase === 'reconnecting');
  const showStop = Boolean(terminal?.id) && alive;
  const commandsSource = commandsMeta.configFile || commandsMeta.source;
  const copyLabel =
    copyState === 'copying'
      ? '复制中…'
      : copyState === 'copied'
        ? '已复制'
        : copyState === 'error'
          ? '复制失败'
          : '复制';
  const responseId = terminal?.id || '';
  const dialogBusy =
    commandsLoading || refreshing || terminalTransition || sending || commandBusyId !== null;

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      ariaBusy={dialogBusy}
      dialogClassName="ao-terminal-dialog"
      testId="main-session-terminal-panel"
    >
      <div className="ao-terminal-panel">
        <header className="ao-terminal-header">
          <div className="ao-terminal-header-copy">
            <span className="ao-terminal-eyebrow">主会话工作区</span>
            <div className="ao-terminal-title-row">
              <h2 id={titleId}>终端</h2>
              {workspaceName ? (
                <span className="ao-terminal-workspace" title={workspaceName}>
                  {workspaceName}
                </span>
              ) : null}
            </div>
            <p id={descriptionId}>
              {workspaceName
                ? `当前会话工作区：${workspaceName}。支持命令运行、交互输入与只读回看。`
                : '当前会话工作区的运行命令、交互输入与只读回看。'}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-terminal-button is-quiet"
            aria-label="关闭终端面板"
            title="关闭终端面板"
            data-testid="terminal-panel-close"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-terminal-panel-body">
          <section
            className="ao-terminal-commands"
            aria-labelledby={`${baseId}-commands-title`}
            data-testid="terminal-commands"
          >
            <div className="ao-terminal-commands-head">
              <div className="ao-terminal-commands-heading">
                <h3 id={`${baseId}-commands-title`}>运行命令</h3>
                {commandsSource && !commandsLoading ? (
                  <span className="ao-terminal-commands-source">{commandsSource}</span>
                ) : null}
              </div>
              {readOnly ? (
                <span className="ao-terminal-readonly-note" data-testid="terminal-readonly-note">
                  会话已归档，终端只读
                </span>
              ) : null}
            </div>

            {commandsLoading ? (
              <div
                className="ao-terminal-inline-loading"
                role="status"
                aria-busy="true"
                data-testid="terminal-commands-loading"
              >
                <span className="ao-terminal-spinner" aria-hidden="true" />
                正在加载 orca.yaml 命令…
              </div>
            ) : commandsError ? (
              <div
                className="ao-terminal-inline-error"
                role="alert"
                data-testid="terminal-commands-error"
              >
                <span>{commandsError}</span>
                <button
                  type="button"
                  className="ao-terminal-inline-button"
                  disabled={commandsLoading}
                  data-testid="terminal-commands-retry"
                  onClick={handleCommandsRetry}
                >
                  重试
                </button>
              </div>
            ) : commands.length === 0 ? (
              <div
                className="ao-terminal-empty-inline"
                role="status"
                data-testid="terminal-commands-empty"
              >
                当前工作区没有可运行的 orca.yaml 命令（testCommand / runCommand）
              </div>
            ) : (
              <div className="ao-terminal-command-list">
                {commands.map((command) => {
                  const busy = commandBusyId === command.id;
                  return (
                    <button
                      key={command.id}
                      type="button"
                      className="ao-terminal-command-button"
                      title={command.command}
                      disabled={commandsLocked}
                      aria-busy={busy || undefined}
                      data-testid={`terminal-command-${command.id}`}
                      onClick={() => void runCommand(command)}
                    >
                      {busy ? <span className="ao-terminal-spinner" aria-hidden="true" /> : null}
                      <span>{commandButtonLabel(command)}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {commandError ? (
              <div
                className="ao-terminal-inline-error"
                role="alert"
                data-testid="terminal-command-error"
              >
                {commandError}
              </div>
            ) : null}
          </section>

          <section className="ao-terminal-session" aria-labelledby={`${baseId}-session-title`}>
            <div className="ao-terminal-toolbar">
              <div className="ao-terminal-toolbar-status">
                <span
                  className="ao-terminal-status"
                  data-tone={phaseTone(phase)}
                  role="status"
                  data-testid="terminal-status"
                >
                  {terminalPhaseLabel(phase)}
                </span>
                {terminal?.shell ? (
                  <code className="ao-terminal-meta" title={terminal.shell}>
                    {terminal.shell}
                  </code>
                ) : null}
                {terminal?.cols && terminal?.rows ? (
                  <span className="ao-terminal-meta">
                    {terminal.cols}×{terminal.rows}
                  </span>
                ) : null}
              </div>

              <div className="ao-terminal-actions">
                {showReconnect ? (
                  <button
                    type="button"
                    className="ao-terminal-button"
                    title="重新连接当前终端并重放输出"
                    disabled={phase === 'reconnecting' || writeBusy}
                    aria-busy={phase === 'reconnecting' || undefined}
                    data-testid="terminal-reconnect"
                    onClick={() => void handleReconnect()}
                  >
                    {phase === 'reconnecting' ? '重连中…' : '重连'}
                  </button>
                ) : null}
                {showStartButton ? (
                  <button
                    type="button"
                    className="ao-terminal-button is-primary"
                    disabled={phase === 'starting' || writeBusy}
                    aria-busy={phase === 'starting' || undefined}
                    data-testid="terminal-start"
                    onClick={handleStart}
                  >
                    {phase === 'starting' ? '启动中…' : '启动终端'}
                  </button>
                ) : null}
                {showStop ? (
                  <button
                    type="button"
                    className="ao-terminal-button is-danger"
                    disabled={readOnly || phase !== 'running' || stopConfirming}
                    aria-busy={phase === 'stopping' || undefined}
                    aria-expanded={stopConfirming}
                    data-testid="terminal-stop"
                    onClick={requestStop}
                  >
                    {phase === 'stopping' ? '停止中…' : '停止终端'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ao-terminal-button"
                  disabled={refreshing || commandsLoading || terminalTransition || writeBusy}
                  aria-busy={refreshing || undefined}
                  data-testid="terminal-refresh"
                  onClick={handleRefresh}
                >
                  {refreshing ? '刷新中…' : '刷新'}
                </button>
              </div>
            </div>

            {stopConfirming ? (
              <div className="ao-terminal-confirm" role="group" aria-label="确认停止终端">
                <span>停止后会结束当前工作区终端进程。</span>
                <button
                  type="button"
                  className="ao-terminal-button is-danger"
                  disabled={phase === 'stopping'}
                  aria-busy={phase === 'stopping' || undefined}
                  data-testid="terminal-stop-confirm"
                  onClick={() => void confirmStop()}
                >
                  {phase === 'stopping' ? '停止中…' : '确认停止终端'}
                </button>
                <button
                  type="button"
                  className="ao-terminal-button is-quiet"
                  disabled={phase === 'stopping'}
                  onClick={cancelStop}
                >
                  取消
                </button>
              </div>
            ) : null}

            {terminalError ? (
              <div
                className="ao-terminal-banner is-danger"
                role="alert"
                data-testid="terminal-error"
              >
                <span>{terminalError}</span>
                {phase === 'error' ? (
                  <button
                    type="button"
                    className="ao-terminal-inline-button"
                    disabled={terminalTransition}
                    data-testid="terminal-retry"
                    onClick={handleTerminalRetry}
                  >
                    重试
                  </button>
                ) : null}
              </div>
            ) : null}

            {stopError ? (
              <div
                className="ao-terminal-banner is-danger"
                role="alert"
                data-testid="terminal-stop-error"
              >
                {stopError}
              </div>
            ) : null}

            {notice ? (
              <div className="ao-terminal-banner is-success" role="status">
                {notice}
              </div>
            ) : null}

            {readOnly && !terminal && phase !== 'loading' && phase !== 'error' ? (
              <div className="ao-terminal-empty" role="status" data-testid="terminal-empty">
                <strong>当前没有可查看的终端会话</strong>
                <span>归档会话不会自动启动新终端。</span>
              </div>
            ) : null}

            <div className="ao-terminal-output-shell" ref={containerRef}>
              <div className="ao-terminal-output-head">
                <h3 id={`${baseId}-session-title`}>终端输出</h3>
                <div className="ao-terminal-output-actions">
                  {responseId ? (
                    <span className="ao-terminal-meta" title={responseId}>
                      {responseId}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="ao-terminal-button is-small"
                    disabled={!output || copyState === 'copying'}
                    aria-busy={copyState === 'copying' || undefined}
                    data-testid="terminal-copy"
                    onClick={() => void handleCopy()}
                  >
                    {copyLabel}
                  </button>
                </div>
              </div>
              <div className="ao-terminal-output-body">
                {!output ? (
                  <div
                    className="ao-terminal-output-empty"
                    role="status"
                    data-testid="terminal-output-empty"
                  >
                    终端暂无输出
                  </div>
                ) : null}
                <pre
                  ref={outputElementRef}
                  className="ao-terminal-output"
                  role="log"
                  aria-label="终端输出"
                  aria-live="polite"
                  tabIndex={0}
                  data-testid="terminal-output"
                >
                  {output}
                </pre>
              </div>
            </div>

            {!readOnly ? (
              <form className="ao-terminal-input-row" onSubmit={handleInputSubmit}>
                <label className="ao-terminal-sr-only" htmlFor={inputId}>
                  终端输入
                </label>
                <textarea
                  id={inputId}
                  className="ao-terminal-input"
                  rows={1}
                  value={input}
                  placeholder="输入命令后回车发送…"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={inputLocked}
                  aria-invalid={inputError ? true : undefined}
                  data-testid="terminal-input"
                  onChange={(event) => {
                    setInput(event.target.value);
                    if (inputError) setInputError('');
                  }}
                  onKeyDown={handleInputKeyDown}
                />
                <button
                  type="submit"
                  className="ao-terminal-button is-primary"
                  disabled={inputLocked || Boolean(validateTerminalInput(input))}
                  aria-busy={sending || undefined}
                  data-testid="terminal-send"
                >
                  {sending ? '发送中…' : '发送'}
                </button>
              </form>
            ) : null}

            {inputError ? (
              <div
                className="ao-terminal-inline-error ao-terminal-input-error"
                role="alert"
                data-testid="terminal-input-error"
              >
                {inputError}
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </Modal>
  );
}
