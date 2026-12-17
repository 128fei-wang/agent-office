import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { TerminalDescriptor } from '../../api/types';
import {
  appendTerminalOutput,
  calculateTerminalSize,
  decodeTerminalData,
  terminalErrorCode,
  terminalErrorMessage
} from './terminalText';
import './workbench.css';

export interface WorkbenchTerminalPanelProps {
  codeRunId: string;
}

type TerminalPhase =
  | 'loading'
  | 'idle'
  | 'starting'
  | 'running'
  | 'reconnecting'
  | 'disconnected'
  | 'stopping'
  | 'stopped'
  | 'error';

const PHASE_LABELS: Record<TerminalPhase, string> = {
  loading: '正在检查终端',
  idle: '未启动',
  starting: '正在启动',
  running: '运行中',
  reconnecting: '正在重连',
  disconnected: '连接中断',
  stopping: '正在停止',
  stopped: '已停止',
  error: '终端不可用'
};

export function WorkbenchTerminalPanel({ codeRunId }: WorkbenchTerminalPanelProps) {
  const [terminal, setTerminal] = useState<TerminalDescriptor | null>(null);
  const [phase, setPhase] = useState<TerminalPhase>('loading');
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const [stopError, setStopError] = useState('');
  const [notice, setNotice] = useState('');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [listNonce, setListNonce] = useState(0);
  const [readNonce, setReadNonce] = useState(0);

  const inputId = useId();
  const terminalRef = useRef<TerminalDescriptor | null>(null);
  const cursorRef = useRef(0);
  const outputRef = useRef('');
  const listEpochRef = useRef(0);
  const startRef = useRef(false);
  const stopRef = useRef(false);
  const reconnectRef = useRef(false);
  const sendRef = useRef(false);
  const resizeRef = useRef({ cols: 100, rows: 30 });
  const resizeTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const outputElementRef = useRef<HTMLPreElement>(null);

  terminalRef.current = terminal;

  useEffect(() => {
    let cancelled = false;
    const epoch = listEpochRef.current + 1;
    listEpochRef.current = epoch;
    terminalRef.current = null;
    cursorRef.current = 0;
    outputRef.current = '';
    setTerminal(null);
    setOutput('');
    setPhase('loading');
    setError('');
    setStopError('');
    setNotice('');

    async function load(): Promise<void> {
      try {
        const listed = await api.listRunTerminals(codeRunId);
        if (cancelled || listEpochRef.current !== epoch) return;
        const rows = Array.isArray(listed.terminals) ? listed.terminals : [];
        const candidate = rows[rows.length - 1];
        if (!candidate) {
          setPhase('idle');
          return;
        }
        const attached = await api.attachRunTerminal(codeRunId, candidate.id);
        if (cancelled || listEpochRef.current !== epoch) return;
        const nextTerminal = attached.terminal;
        terminalRef.current = nextTerminal;
        setTerminal(nextTerminal);
        setPhase(nextTerminal.alive ? 'running' : 'stopped');
        if (!nextTerminal.alive) setNotice('终端进程已退出。');
      } catch (err) {
        if (cancelled || listEpochRef.current !== epoch) return;
        const code = terminalErrorCode(err);
        if (code === 'terminal_not_started' || code === 'terminal_not_found') {
          setPhase('idle');
          return;
        }
        setError(terminalErrorMessage(err));
        setPhase('error');
      }
    }

    void load();
    return () => {
      cancelled = true;
      if (listEpochRef.current === epoch) listEpochRef.current += 1;
    };
  }, [codeRunId, listNonce]);

  useEffect(() => {
    const terminalId = terminal?.id || '';
    if (!terminalId) return;
    let cancelled = false;
    let timer: number | undefined;

    async function poll(): Promise<void> {
      if (cancelled || stopRef.current) return;
      try {
        const data = await api.readRunTerminal(codeRunId, {
          cursor: cursorRef.current,
          wait: 10,
          terminalId
        });
        if (cancelled || stopRef.current) return;
        const chunk = data.terminal;
        cursorRef.current = Number(chunk.cursor ?? cursorRef.current);
        let nextOutput = outputRef.current;
        if (chunk.reset) nextOutput = '';
        if (chunk.data) {
          nextOutput = appendTerminalOutput(nextOutput, decodeTerminalData(chunk.data));
        }
        outputRef.current = nextOutput;
        setOutput(nextOutput);
        setTerminal((previous) => (previous ? { ...previous, ...chunk } : previous));
        setError('');
        if (chunk.alive) {
          setPhase('running');
          timer = window.setTimeout(() => void poll(), chunk.data ? 0 : 150);
        } else if (chunk.data) {
          timer = window.setTimeout(() => void poll(), 0);
        } else {
          setPhase('stopped');
          setNotice('终端进程已退出。');
        }
      } catch (err) {
        if (cancelled || stopRef.current) return;
        const code = terminalErrorCode(err);
        setError(terminalErrorMessage(err));
        if (
          code === 'terminal_lost' ||
          code === 'terminal_not_found' ||
          code === 'terminal_stopped' ||
          code === 'terminal_exited'
        ) {
          setPhase('error');
        } else {
          setPhase('disconnected');
        }
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [codeRunId, terminal?.id, readNonce]);

  useEffect(() => {
    const element = outputElementRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [output]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const next = calculateTerminalSize(rect.width, rect.height);
      if (next.cols === resizeRef.current.cols && next.rows === resizeRef.current.rows) {
        return;
      }
      resizeRef.current = next;
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = window.setTimeout(() => {
        const active = terminalRef.current;
        if (!active?.id || !active.alive) return;
        void api
          .resizeRunTerminal(codeRunId, active.id, next.cols, next.rows)
          .then(() => {
            setTerminal((previous) =>
              previous?.id === active.id
                ? { ...previous, cols: next.cols, rows: next.rows }
                : previous
            );
          })
          .catch(() => {
            // Resize is best effort; terminal persistence must not be blocked.
          });
      }, 300);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
    };
  }, [codeRunId]);

  async function startTerminal(): Promise<void> {
    if (startRef.current) return;
    startRef.current = true;
    setPhase('starting');
    setError('');
    setStopError('');
    setNotice('');
    const element = containerRef.current;
    const size = calculateTerminalSize(element?.clientWidth || 0, element?.clientHeight || 0);
    resizeRef.current = size;
    try {
      const data = await api.startRunTerminal(codeRunId, size);
      const nextTerminal = data.terminal;
      terminalRef.current = nextTerminal;
      cursorRef.current = 0;
      outputRef.current = '';
      setTerminal(nextTerminal);
      setOutput('');
      setPhase(nextTerminal.alive ? 'running' : 'stopped');
      setNotice(nextTerminal.alive ? '终端已启动' : '终端进程已退出。');
    } catch (err) {
      setPhase('idle');
      setError(terminalErrorMessage(err));
    } finally {
      startRef.current = false;
    }
  }

  async function reconnectTerminal(): Promise<void> {
    const active = terminalRef.current;
    if (!active?.id || reconnectRef.current) return;
    reconnectRef.current = true;
    setPhase('reconnecting');
    setError('');
    setNotice('');
    try {
      const data = await api.attachRunTerminal(codeRunId, active.id);
      const nextTerminal = data.terminal;
      terminalRef.current = nextTerminal;
      setTerminal(nextTerminal);
      setPhase(nextTerminal.alive ? 'running' : 'stopped');
      if (nextTerminal.alive) {
        setNotice('已重新连接');
        setReadNonce((value) => value + 1);
      } else {
        setNotice('终端进程已退出。');
      }
    } catch (err) {
      setError(terminalErrorMessage(err));
      setPhase('error');
    } finally {
      reconnectRef.current = false;
    }
  }

  async function stopTerminal(): Promise<void> {
    const active = terminalRef.current;
    if (!active?.id || stopRef.current) return;
    stopRef.current = true;
    setPhase('stopping');
    setStopError('');
    setNotice('');
    try {
      const data = await api.stopRunTerminal(codeRunId, active.id);
      const proof =
        data.stopProof ||
        (Array.isArray(data.stopProofs) ? data.stopProofs[data.stopProofs.length - 1] : null);
      if (data.alive !== false || proof?.confirmed !== true) {
        throw new Error('stop_unconfirmed (502)：停止未能确认');
      }
      const stoppedTerminal = {
        ...active,
        alive: false,
        status: 'stopped',
        exitCode:
          typeof proof.exitCode === 'number' || proof.exitCode === null
            ? proof.exitCode
            : active.exitCode
      };
      terminalRef.current = stoppedTerminal;
      setTerminal((previous) => (previous ? { ...previous, ...stoppedTerminal } : stoppedTerminal));
      setPhase('stopped');
      setNotice('终端已停止');
    } catch (err) {
      setStopError(terminalErrorMessage(err));
      setPhase(active.alive ? 'running' : 'disconnected');
      if (active.alive) setReadNonce((value) => value + 1);
    } finally {
      stopRef.current = false;
    }
  }

  async function sendText(raw: string): Promise<void> {
    const active = terminalRef.current;
    if (!active?.id || !active.alive || !raw || sendRef.current) return;
    sendRef.current = true;
    setSending(true);
    setError('');
    try {
      await api.sendRunTerminalInput(codeRunId, active.id, raw);
      if (raw.endsWith('\n')) {
        setInput((current) => (current ? '' : current));
      }
    } catch (err) {
      const code = terminalErrorCode(err);
      setError(terminalErrorMessage(err));
      if (code === 'terminal_exited' || code === 'terminal_lost' || code === 'terminal_not_found') {
        setPhase('error');
      } else if (
        code === 'bad_input' ||
        code === 'input_too_large' ||
        code === 'terminal_write_failed'
      ) {
        setPhase('running');
      } else {
        setPhase('disconnected');
      }
    } finally {
      sendRef.current = false;
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!input.trim()) return;
    void sendText(`${input}\n`);
  }

  const alive = Boolean(terminal?.alive);
  const busy = phase === 'starting' || phase === 'reconnecting' || phase === 'stopping';
  const showStart = !terminal || phase === 'idle' || phase === 'stopped' || phase === 'error';

  return (
    <div className="ao-wb-terminal-panel" data-testid="workbench-terminal-panel">
      <header className="ao-wb-terminal-head">
        <div className="ao-wb-terminal-status">
          <span className={`ao-wb-terminal-dot is-${phase}`} aria-hidden="true" />
          <strong>{PHASE_LABELS[phase]}</strong>
          {terminal?.shell ? <code>{terminal.shell}</code> : null}
          {terminal?.cols && terminal?.rows ? (
            <span>
              {terminal.cols}×{terminal.rows}
            </span>
          ) : null}
        </div>
        <div className="ao-wb-terminal-actions">
          {phase === 'disconnected' && terminal ? (
            <button
              type="button"
              className="ao-wb-secondary"
              onClick={() => void reconnectTerminal()}
            >
              重连
            </button>
          ) : null}
          {showStart ? (
            <button
              type="button"
              className="ao-wb-primary"
              onClick={() => void startTerminal()}
              disabled={busy}
              aria-busy={phase === 'starting' || undefined}
              data-testid="workbench-terminal-start"
            >
              {phase === 'starting' ? '启动中…' : '启动终端'}
            </button>
          ) : null}
          {terminal && alive ? (
            <button
              type="button"
              className="ao-wb-danger"
              onClick={() => void stopTerminal()}
              disabled={busy}
              aria-busy={phase === 'stopping' || undefined}
              data-testid="workbench-terminal-stop"
            >
              {phase === 'stopping' ? '停止中…' : '停止终端'}
            </button>
          ) : null}
        </div>
      </header>

      {phase === 'loading' ? (
        <div className="ao-wb-empty-inline" role="status">
          <span className="ao-spinner" aria-hidden="true" />
          正在查找终端会话…
        </div>
      ) : null}

      {phase === 'disconnected' && terminal ? (
        <div
          className="ao-wb-inline-warning"
          role="status"
          data-testid="workbench-terminal-disconnected"
        >
          <span>连接中断，终端可能仍在宿主中运行。</span>
          <button
            type="button"
            className="ao-wb-link-button"
            onClick={() => void reconnectTerminal()}
          >
            重连
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="ao-wb-inline-error" role="alert" data-testid="workbench-terminal-error">
          <span>{error}</span>
          {!terminal ? (
            <button
              type="button"
              className="ao-wb-link-button"
              onClick={() => setListNonce((value) => value + 1)}
            >
              重试
            </button>
          ) : alive && phase !== 'running' ? (
            <button
              type="button"
              className="ao-wb-link-button"
              onClick={() => void reconnectTerminal()}
            >
              重试连接
            </button>
          ) : null}
        </div>
      ) : null}

      {stopError ? (
        <div
          className="ao-wb-inline-error"
          role="alert"
          data-testid="workbench-terminal-stop-error"
        >
          <span>{stopError}</span>
          <button type="button" className="ao-wb-link-button" onClick={() => void stopTerminal()}>
            重试停止
          </button>
        </div>
      ) : null}

      {notice ? (
        <div className="ao-wb-inline-notice" role="status" data-testid="workbench-terminal-notice">
          {notice}
        </div>
      ) : null}

      <div className="ao-wb-terminal-body" ref={containerRef}>
        <pre
          ref={outputElementRef}
          className="ao-wb-terminal-output"
          role="log"
          aria-label="终端输出"
          aria-live="polite"
          data-testid="workbench-terminal-output"
        >
          {output || (phase === 'idle' ? '终端尚未启动。' : '终端尚无输出。')}
        </pre>
      </div>

      <form className="ao-wb-terminal-input-row" onSubmit={handleSubmit}>
        <label className="ao-wb-sr-only" htmlFor={inputId}>
          终端输入
        </label>
        <input
          id={inputId}
          className="ao-wb-terminal-input"
          type="text"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="输入命令后回车"
          autoComplete="off"
          spellCheck={false}
          disabled={!alive || sending || phase === 'stopping' || phase === 'stopped'}
        />
        <button
          type="submit"
          className="ao-wb-primary"
          disabled={!alive || sending || !input.trim()}
          aria-busy={sending || undefined}
          data-testid="workbench-terminal-send"
        >
          {sending ? '发送中…' : '发送'}
        </button>
        <button
          type="button"
          className="ao-wb-secondary"
          onClick={() => void sendText('\u0003')}
          disabled={!alive || sending || phase === 'stopping' || phase === 'stopped'}
          aria-label="发送 Ctrl+C"
          title="发送 Ctrl+C"
        >
          Ctrl+C
        </button>
      </form>
    </div>
  );
}
