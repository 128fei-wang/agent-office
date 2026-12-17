import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  FilePreview,
  TerminalDescriptor,
  TerminalReadResult,
  TerminalStartResult,
  TerminalStopResult,
  Transcript
} from '../../api/types';
import { api } from '../../api/client';
import { Inspector } from '../inspector/Inspector';
import { WorkspaceHeader } from '../shell/WorkspaceHeader';
import { WorkbenchModal } from './WorkbenchModal';

vi.mock('../../api/client', () => ({
  api: {
    listRunFiles: vi.fn(),
    readRunFile: vi.fn(),
    writeRunFile: vi.fn(),
    listRunTerminals: vi.fn(),
    startRunTerminal: vi.fn(),
    attachRunTerminal: vi.fn(),
    readRunTerminal: vi.fn(),
    sendRunTerminalInput: vi.fn(),
    resizeRunTerminal: vi.fn(),
    stopRunTerminal: vi.fn()
  }
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pending<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

function apiError(code: string, message = code): Error {
  return Object.assign(new Error(`${code} (400)：${message}`), { code });
}

const terminal: TerminalDescriptor = {
  id: 'term-1',
  runId: 'cr-1',
  cwd: '/tmp/worktree',
  shell: 'zsh',
  cols: 100,
  rows: 30,
  alive: true,
  exitCode: null,
  status: 'running',
  hostedBy: 'session_host'
};

const transcript: Transcript = {
  run: { id: 'orch-1', objective: '工作台验证', status: 'running' },
  workers: [
    {
      id: 'worker-1',
      runId: 'orch-1',
      codeRunId: 'cr-1',
      agentName: 'Worker One',
      branch: 'feat/one',
      status: 'running'
    }
  ],
  dispatches: [
    {
      id: 'worker-1',
      runId: 'orch-1',
      codeRunId: 'cr-1',
      agentName: 'Worker One',
      branch: 'feat/one',
      status: 'running'
    }
  ],
  tasks: [],
  gates: [],
  messages: [],
  queue: []
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listRunFiles).mockImplementation(async (_codeRunId, path = '') => ({
    tree: {
      worktree: '/mock/worktree',
      path,
      entries:
        path === ''
          ? [
              { name: 'src', path: 'src', type: 'dir' },
              { name: 'README.md', path: 'README.md', type: 'file', size: 7 }
            ]
          : [],
      truncated: false
    }
  }));
  vi.mocked(api.readRunFile).mockResolvedValue({
    file: {
      path: 'README.md',
      name: 'README.md',
      size: 7,
      binary: false,
      truncated: false,
      content: 'hello\n'
    }
  });
  vi.mocked(api.listRunTerminals).mockResolvedValue({ terminals: [] });
  vi.mocked(api.startRunTerminal).mockResolvedValue({
    ok: true,
    terminal,
    terminals: [terminal]
  });
  vi.mocked(api.attachRunTerminal).mockResolvedValue({
    ok: true,
    terminal,
    terminals: [terminal]
  });
  vi.mocked(api.readRunTerminal).mockImplementation(() => pending<TerminalReadResult>());
  vi.mocked(api.sendRunTerminalInput).mockResolvedValue({ ok: true });
  vi.mocked(api.resizeRunTerminal).mockResolvedValue({ ok: true, cols: 100, rows: 30 });
  vi.mocked(api.stopRunTerminal).mockResolvedValue({
    ok: true,
    alive: false,
    stopProof: { confirmed: true, pid: 123, pidAlive: false, groupAlive: false },
    terminals: []
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('WorkbenchModal', () => {
  it('打开文本文件、保留失败草稿并完成保存四态与防重复提交', async () => {
    const firstSave = deferred<{ file: FilePreview }>();
    vi.mocked(api.writeRunFile)
      .mockReturnValueOnce(firstSave.promise)
      .mockResolvedValueOnce({
        file: {
          path: 'README.md',
          name: 'README.md',
          size: 10,
          binary: false,
          truncated: false,
          content: 'updated\n'
        }
      });

    render(<WorkbenchModal open onClose={vi.fn()} transcript={transcript} />);
    fireEvent.click(await screen.findByRole('button', { name: 'README.md' }));
    const editor = await screen.findByTestId('workbench-textarea');
    expect(api.readRunFile).toHaveBeenCalledWith('cr-1', 'README.md');
    expect(editor).toHaveValue('hello\n');

    fireEvent.change(editor, { target: { value: 'updated\n' } });
    const save = screen.getByTestId('workbench-save');
    expect(save).toBeEnabled();
    expect(screen.getByText('未保存')).toBeInTheDocument();

    fireEvent.click(save);
    expect(save).toHaveTextContent('保存中…');
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(save);
    expect(api.writeRunFile).toHaveBeenCalledTimes(1);
    expect(api.writeRunFile).toHaveBeenCalledWith('cr-1', 'README.md', 'updated\n');

    await act(async () => {
      firstSave.reject(apiError('binary_file', '二进制文件不可编辑'));
    });
    expect(await screen.findByTestId('workbench-save-error')).toHaveTextContent(
      '二进制文件不可编辑。'
    );
    expect(editor).toHaveValue('updated\n');
    expect(screen.getByText('未保存')).toBeInTheDocument();
    expect(save).toBeEnabled();

    fireEvent.click(save);
    expect(save).toHaveTextContent('保存中…');
    await waitFor(() =>
      expect(screen.getByTestId('workbench-save-notice')).toHaveTextContent('已保存')
    );
    expect(save).toBeDisabled();
    expect(screen.queryByText('未保存')).not.toBeInTheDocument();
    expect(editor).toHaveValue('updated\n');
  });

  it('切换文件后在当前弹窗内保留未保存草稿', async () => {
    vi.mocked(api.listRunFiles).mockResolvedValue({
      tree: {
        worktree: '/mock/worktree',
        path: '',
        entries: [
          { name: 'README.md', path: 'README.md', type: 'file', size: 7 },
          { name: 'NOTES.md', path: 'NOTES.md', type: 'file', size: 5 }
        ],
        truncated: false
      }
    });
    vi.mocked(api.readRunFile).mockImplementation(async (_codeRunId, path) => ({
      file: {
        path,
        name: path,
        size: path === 'README.md' ? 7 : 5,
        binary: false,
        truncated: false,
        content: path === 'README.md' ? 'hello\n' : 'notes'
      }
    }));

    render(<WorkbenchModal open onClose={vi.fn()} transcript={transcript} />);
    fireEvent.click(await screen.findByRole('button', { name: 'README.md' }));
    const editor = await screen.findByTestId('workbench-textarea');
    fireEvent.change(editor, { target: { value: 'unsaved readme\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'NOTES.md' }));
    await waitFor(() => expect(screen.getByTestId('workbench-textarea')).toHaveValue('notes'));
    fireEvent.click(screen.getByRole('button', { name: 'README.md' }));
    await waitFor(() =>
      expect(screen.getByTestId('workbench-textarea')).toHaveValue('unsaved readme\n')
    );
    expect(screen.getByText('未保存')).toBeInTheDocument();
  });

  it('终端启动、ANSI 输出、输入发送与停止均显示处理态并防重复操作', async () => {
    const start = deferred<TerminalStartResult>();
    const send = deferred<{ ok: boolean }>();
    const stop = deferred<TerminalStopResult>();
    vi.mocked(api.startRunTerminal).mockReturnValue(start.promise);
    vi.mocked(api.sendRunTerminalInput).mockReturnValue(send.promise);
    vi.mocked(api.stopRunTerminal).mockReturnValue(stop.promise);
    let readCalls = 0;
    vi.mocked(api.readRunTerminal).mockImplementation(() => {
      readCalls += 1;
      if (readCalls === 1) {
        return Promise.resolve({
          terminal: {
            ...terminal,
            cursor: 14,
            data: window.btoa('\u001b[32mREADY\u001b[0m\r\n'),
            reset: false,
            alive: true
          }
        });
      }
      return pending<TerminalReadResult>();
    });

    render(<WorkbenchModal open onClose={vi.fn()} transcript={transcript} />);
    fireEvent.click(screen.getByRole('tab', { name: '终端' }));
    const startButton = await screen.findByTestId('workbench-terminal-start');
    fireEvent.click(startButton);
    expect(startButton).toHaveTextContent('启动中…');
    expect(startButton).toBeDisabled();
    expect(startButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(startButton);
    expect(api.startRunTerminal).toHaveBeenCalledTimes(1);

    await act(async () => {
      start.resolve({ ok: true, terminal, terminals: [terminal] });
    });
    await waitFor(() =>
      expect(screen.getByTestId('workbench-terminal-output').textContent).toContain('READY')
    );
    const output = screen.getByTestId('workbench-terminal-output').textContent || '';
    expect(output).not.toContain('\u001b');

    const input = screen.getByLabelText('终端输入');
    fireEvent.change(input, { target: { value: 'echo hi' } });
    const sendButton = screen.getByTestId('workbench-terminal-send');
    fireEvent.click(sendButton);
    expect(sendButton).toHaveTextContent('发送中…');
    expect(sendButton).toBeDisabled();
    expect(sendButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(api.sendRunTerminalInput).toHaveBeenCalledTimes(1);
    expect(api.sendRunTerminalInput).toHaveBeenCalledWith('cr-1', 'term-1', 'echo hi\n');
    await act(async () => {
      send.resolve({ ok: true });
    });
    await waitFor(() => expect(input).toHaveValue(''));

    const stopButton = screen.getByTestId('workbench-terminal-stop');
    fireEvent.click(stopButton);
    expect(stopButton).toHaveTextContent('停止中…');
    expect(stopButton).toBeDisabled();
    expect(stopButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(stopButton);
    expect(api.stopRunTerminal).toHaveBeenCalledTimes(1);
    await act(async () => {
      stop.resolve({
        ok: true,
        alive: false,
        stopped: true,
        stopProof: { confirmed: true, pid: 123, pidAlive: false, groupAlive: false },
        terminals: []
      });
    });
    expect(await screen.findByTestId('workbench-terminal-notice')).toHaveTextContent('终端已停止');
    expect(screen.queryByTestId('workbench-terminal-stop')).not.toBeInTheDocument();
    expect(screen.getByTestId('workbench-terminal-start')).toBeInTheDocument();
    expect(screen.getByTestId('workbench-terminal-output').textContent).toContain('READY');
  });

  it('warm attach 回放输出，断线后重连中即时可见并恢复读取', async () => {
    const reconnect = deferred<TerminalStartResult>();
    vi.mocked(api.listRunTerminals).mockResolvedValue({ terminals: [terminal] });
    vi.mocked(api.attachRunTerminal)
      .mockResolvedValueOnce({ ok: true, terminal, terminals: [terminal] })
      .mockReturnValueOnce(reconnect.promise);
    let readCalls = 0;
    vi.mocked(api.readRunTerminal).mockImplementation(() => {
      readCalls += 1;
      if (readCalls === 1) {
        return Promise.resolve({
          terminal: {
            ...terminal,
            cursor: 9,
            data: window.btoa('REPLAYED\n'),
            reset: false,
            alive: true
          }
        });
      }
      if (readCalls === 2) return Promise.reject(apiError('daemon_unavailable', '宿主不可达'));
      return pending<TerminalReadResult>();
    });

    render(<WorkbenchModal open onClose={vi.fn()} transcript={transcript} />);
    fireEvent.click(screen.getByRole('tab', { name: '终端' }));
    await waitFor(() =>
      expect(screen.getByTestId('workbench-terminal-output').textContent).toContain('REPLAYED')
    );
    const disconnected = await screen.findByTestId('workbench-terminal-disconnected');
    expect(disconnected).toHaveTextContent('连接中断');
    expect(screen.getByText('连接中断')).toBeInTheDocument();
    expect(api.attachRunTerminal).toHaveBeenCalledWith('cr-1', 'term-1');

    fireEvent.click(within(disconnected).getByRole('button', { name: '重连' }));
    expect(screen.getByText('正在重连')).toBeInTheDocument();
    expect(screen.queryByTestId('workbench-terminal-disconnected')).not.toBeInTheDocument();
    await act(async () => {
      reconnect.resolve({ ok: true, terminal, terminals: [terminal] });
    });
    expect(await screen.findByTestId('workbench-terminal-notice')).toHaveTextContent('已重新连接');
    expect(screen.getByText('运行中')).toBeInTheDocument();
    expect(api.attachRunTerminal).toHaveBeenCalledTimes(2);
  });

  it('终端丢失时显示错误映射并允许重新启动', async () => {
    vi.mocked(api.listRunTerminals).mockResolvedValue({ terminals: [terminal] });
    vi.mocked(api.attachRunTerminal).mockResolvedValue({
      ok: true,
      terminal,
      terminals: [terminal]
    });
    vi.mocked(api.readRunTerminal).mockRejectedValue(apiError('terminal_lost', '丢失'));
    vi.mocked(api.startRunTerminal).mockResolvedValueOnce({
      ok: true,
      terminal: { ...terminal, id: 'term-2' },
      terminals: [{ ...terminal, id: 'term-2' }]
    });

    render(<WorkbenchModal open onClose={vi.fn()} transcript={transcript} />);
    fireEvent.click(screen.getByRole('tab', { name: '终端' }));
    expect(await screen.findByTestId('workbench-terminal-error')).toHaveTextContent(
      '终端宿主已退出，无法继续连接。请重新启动终端。'
    );
    expect(screen.getByText('终端不可用')).toBeInTheDocument();
    const startButton = screen.getByTestId('workbench-terminal-start');
    fireEvent.click(startButton);
    expect(api.startRunTerminal).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('workbench-terminal-stop')).toBeInTheDocument());
  });

  it('停止证明缺失时保留运行态错误并提供重试', async () => {
    vi.mocked(api.listRunTerminals).mockResolvedValue({ terminals: [terminal] });
    vi.mocked(api.attachRunTerminal).mockResolvedValue({
      ok: true,
      terminal,
      terminals: [terminal]
    });
    vi.mocked(api.readRunTerminal).mockImplementation(() => pending<TerminalReadResult>());
    vi.mocked(api.stopRunTerminal).mockResolvedValue({
      ok: true,
      alive: false,
      stopProof: { confirmed: false, pidAlive: true },
      terminals: [terminal]
    });

    render(<WorkbenchModal open onClose={vi.fn()} transcript={transcript} />);
    fireEvent.click(screen.getByRole('tab', { name: '终端' }));
    const stopButton = await screen.findByTestId('workbench-terminal-stop');
    fireEvent.click(stopButton);
    expect(await screen.findByTestId('workbench-terminal-stop-error')).toHaveTextContent(
      '停止未能确认，终端可能仍在运行，请重试。'
    );
    expect(screen.getByTestId('workbench-terminal-stop')).toBeInTheDocument();
    expect(screen.queryByTestId('workbench-terminal-notice')).not.toBeInTheDocument();
    fireEvent.click(
      within(screen.getByTestId('workbench-terminal-stop-error')).getByRole('button', {
        name: '重试停止'
      })
    );
    await waitFor(() => expect(api.stopRunTerminal).toHaveBeenCalledTimes(2));
  });

  it('无 code run 时显示空态，Escape 通过共享 Modal 关闭', () => {
    const onClose = vi.fn();
    render(
      <WorkbenchModal
        open
        onClose={onClose}
        transcript={{ ...transcript, workers: [], dispatches: [] }}
      />
    );
    expect(screen.getByTestId('workbench-empty')).toHaveTextContent('当前运行还没有 code run');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Header 更多菜单可打开工作台入口', () => {
    const onOpenWorkbench = vi.fn();
    render(
      <WorkspaceHeader
        run={transcript.run}
        transcript={transcript}
        loading={false}
        onToggleSidebar={vi.fn()}
        onNewRun={vi.fn()}
        onRefresh={vi.fn()}
        onOpenWorkbench={onOpenWorkbench}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(
      within(screen.getByRole('menu', { name: '更多操作' })).getByRole('menuitem', {
        name: '打开工作台编辑器与终端'
      })
    );
    expect(onOpenWorkbench).toHaveBeenCalledTimes(1);
  });

  it('Inspector 可携带当前 codeRunId 打开工作台', async () => {
    const onOpenWorkbench = vi.fn();
    render(<Inspector transcript={transcript} onOpenWorkbench={onOpenWorkbench} />);
    await screen.findByRole('button', { name: 'README.md' });
    fireEvent.click(screen.getByRole('button', { name: '打开工作台编辑器与终端' }));
    expect(onOpenWorkbench).toHaveBeenCalledWith('cr-1');
  });
});
