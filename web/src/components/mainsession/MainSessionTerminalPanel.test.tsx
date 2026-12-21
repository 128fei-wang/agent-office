import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSessionCommandsResponse,
  TerminalDescriptor,
  TerminalListResult,
  TerminalReadChunk,
  TerminalReadResult,
  TerminalStartResult,
  TerminalStopResult
} from '../../api/types';
import { MainSessionTerminalPanel } from './MainSessionTerminalPanel';

const apiMocks = vi.hoisted(() => ({
  getAgentSessionCommands: vi.fn(),
  listAgentSessionTerminals: vi.fn(),
  startAgentSessionTerminal: vi.fn(),
  attachAgentSessionTerminal: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  writeAgentSessionTerminal: vi.fn(),
  resizeAgentSessionTerminal: vi.fn(),
  stopAgentSessionTerminal: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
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

function makeCommands(
  overrides: Partial<AgentSessionCommandsResponse> = {}
): AgentSessionCommandsResponse {
  return {
    ok: true,
    source: 'orca.yaml',
    configFile: 'orca.yaml',
    commands: [
      { id: 'test', label: '运行测试', command: 'pnpm test' },
      { id: 'run', label: '运行项目', command: 'pnpm dev' }
    ],
    errors: [],
    errorMessage: '',
    ...overrides
  };
}

function makeTerminal(overrides: Partial<TerminalDescriptor> = {}): TerminalDescriptor {
  return {
    id: 'term-1',
    cwd: '/tmp/workspace',
    shell: '/bin/zsh',
    cols: 100,
    rows: 30,
    alive: true,
    exitCode: null,
    status: 'running',
    ...overrides
  };
}

function makeChunk(overrides: Partial<TerminalReadChunk> = {}): TerminalReadChunk {
  return {
    ...makeTerminal(),
    cursor: 0,
    data: '',
    reset: false,
    alive: true,
    ...overrides
  };
}

function encodeTerminalText(text: string): string {
  return window.btoa(text);
}

function renderPanel(overrides: Partial<ComponentProps<typeof MainSessionTerminalPanel>> = {}) {
  const props: ComponentProps<typeof MainSessionTerminalPanel> = {
    open: true,
    sessionId: 'sess-1',
    workspaceName: 'Alpha Workspace',
    readOnly: false,
    onClose: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<MainSessionTerminalPanel {...props} />)
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.getAgentSessionCommands.mockResolvedValue(makeCommands());
  apiMocks.listAgentSessionTerminals.mockResolvedValue({
    ok: true,
    terminals: []
  } satisfies TerminalListResult);
  apiMocks.startAgentSessionTerminal.mockResolvedValue({
    ok: true,
    terminal: makeTerminal(),
    terminals: [makeTerminal()]
  } satisfies TerminalStartResult);
  apiMocks.attachAgentSessionTerminal.mockResolvedValue({
    ok: true,
    terminal: makeTerminal(),
    terminals: [makeTerminal()]
  } satisfies TerminalStartResult);
  apiMocks.readAgentSessionTerminal.mockImplementation(
    () => new Promise<TerminalReadResult>(() => {})
  );
  apiMocks.writeAgentSessionTerminal.mockResolvedValue({ ok: true });
  apiMocks.resizeAgentSessionTerminal.mockResolvedValue({ ok: true, cols: 100, rows: 30 });
  apiMocks.stopAgentSessionTerminal.mockResolvedValue({
    ok: true,
    alive: false,
    stopped: true,
    stopProof: { confirmed: true }
  } satisfies TerminalStopResult);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('MainSessionTerminalPanel', () => {
  it('open=false 时不渲染且不请求接口', () => {
    const view = renderPanel({ open: false });
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('main-session-terminal-panel')).not.toBeInTheDocument();
    expect(apiMocks.getAgentSessionCommands).not.toHaveBeenCalled();
    expect(apiMocks.listAgentSessionTerminals).not.toHaveBeenCalled();
  });

  it('打开后并行加载命令与终端列表，并自动启动终端', async () => {
    const commandsPending = deferred<AgentSessionCommandsResponse>();
    const listPending = deferred<TerminalListResult>();
    const startPending = deferred<TerminalStartResult>();
    apiMocks.getAgentSessionCommands.mockReturnValueOnce(commandsPending.promise);
    apiMocks.listAgentSessionTerminals.mockReturnValueOnce(listPending.promise);
    apiMocks.startAgentSessionTerminal.mockReturnValueOnce(startPending.promise);

    renderPanel();

    expect(apiMocks.getAgentSessionCommands).toHaveBeenCalledWith('sess-1');
    expect(apiMocks.listAgentSessionTerminals).toHaveBeenCalledWith('sess-1');
    expect(screen.getByTestId('terminal-commands-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('正在检查终端');
    expect(screen.getByTestId('terminal-panel-close')).toHaveFocus();
    expect(screen.getByRole('dialog', { name: '终端' })).toBeInTheDocument();
    expect(screen.getByText('Alpha Workspace')).toBeInTheDocument();

    await act(async () => {
      commandsPending.resolve(makeCommands());
      listPending.resolve({ ok: true, terminals: [] });
      await Promise.resolve();
    });

    expect(await screen.findByTestId('terminal-command-test')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.startAgentSessionTerminal).toHaveBeenCalledWith('sess-1', {
        cols: 100,
        rows: 30
      })
    );
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('正在启动');
    expect(screen.getByTestId('terminal-start')).toBeDisabled();
    expect(screen.getByTestId('terminal-start')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      startPending.resolve({
        ok: true,
        terminal: makeTerminal(),
        terminals: [makeTerminal()]
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中'));
    await waitFor(() =>
      expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledWith('sess-1', {
        cursor: 0,
        wait: 10,
        terminalId: 'term-1'
      })
    );
    expect(screen.getByTestId('terminal-command-test')).toBeEnabled();
    expect(screen.getByTestId('terminal-output-empty')).toHaveTextContent('终端暂无输出');
  });

  it('attach 存活终端后轮询追加输出，并在 reset 时清空旧内容', async () => {
    const terminal = makeTerminal();
    const firstRead = deferred<TerminalReadResult>();
    const resetRead = deferred<TerminalReadResult>();
    const tailRead = deferred<TerminalReadResult>();
    apiMocks.listAgentSessionTerminals.mockResolvedValueOnce({
      ok: true,
      terminals: [terminal]
    });
    apiMocks.attachAgentSessionTerminal.mockResolvedValueOnce({
      ok: true,
      terminal,
      terminals: [terminal]
    });
    apiMocks.readAgentSessionTerminal
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(resetRead.promise)
      .mockReturnValueOnce(tailRead.promise);

    renderPanel();

    await waitFor(() =>
      expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledWith('sess-1', {
        cursor: 0,
        wait: 10,
        terminalId: 'term-1'
      })
    );
    expect(apiMocks.attachAgentSessionTerminal).toHaveBeenCalledWith('sess-1', 'term-1');
    expect(apiMocks.startAgentSessionTerminal).not.toHaveBeenCalled();

    await act(async () => {
      firstRead.resolve({
        ok: true,
        terminal: makeChunk({
          cursor: 7,
          data: encodeTerminalText('\u001b[32mREADY\u001b[0m\n'),
          reset: false
        })
      });
      await Promise.resolve();
    });

    const output = screen.getByTestId('terminal-output');
    await waitFor(() => expect(output).toHaveTextContent('READY'));
    expect(output.textContent).toBe('READY\n');
    expect(output.textContent).not.toContain('\u001b');
    expect(screen.queryByTestId('terminal-output-empty')).not.toBeInTheDocument();

    await waitFor(() => expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(2));
    await act(async () => {
      resetRead.resolve({
        ok: true,
        terminal: makeChunk({
          cursor: 12,
          data: encodeTerminalText('FRESH\n'),
          reset: true
        })
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('terminal-output')).toHaveTextContent('FRESH'));
    expect(screen.getByTestId('terminal-output').textContent).toBe('FRESH\n');
    await waitFor(() => expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(3));
    expect(apiMocks.readAgentSessionTerminal).toHaveBeenNthCalledWith(2, 'sess-1', {
      cursor: 7,
      wait: 10,
      terminalId: 'term-1'
    });
    expect(apiMocks.readAgentSessionTerminal).toHaveBeenNthCalledWith(3, 'sess-1', {
      cursor: 12,
      wait: 10,
      terminalId: 'term-1'
    });
  });

  it('chunk.alive=false 且无新数据时进入 stopped 并提示进程退出', async () => {
    const terminal = makeTerminal();
    apiMocks.listAgentSessionTerminals.mockResolvedValueOnce({
      ok: true,
      terminals: [terminal]
    });
    apiMocks.attachAgentSessionTerminal.mockResolvedValueOnce({
      ok: true,
      terminal,
      terminals: [terminal]
    });
    apiMocks.readAgentSessionTerminal.mockResolvedValueOnce({
      ok: true,
      terminal: makeChunk({ cursor: 3, data: '', alive: false, status: 'exited', exitCode: 0 })
    });

    renderPanel();

    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('已停止'));
    expect(screen.getByText('终端进程已退出')).toBeInTheDocument();
    expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(1);
  });

  it('点击 orca.yaml 命令按钮写入完整命令并防重复提交', async () => {
    const writePending = deferred<{ ok?: boolean }>();
    apiMocks.writeAgentSessionTerminal.mockReturnValueOnce(writePending.promise);

    renderPanel();

    const button = await screen.findByTestId('terminal-command-test');
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveTextContent('运行测试');
    expect(button).toHaveAttribute('title', 'pnpm test');

    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(apiMocks.writeAgentSessionTerminal).toHaveBeenCalledTimes(1));
    expect(apiMocks.writeAgentSessionTerminal).toHaveBeenCalledWith(
      'sess-1',
      'term-1',
      'pnpm test\n'
    );

    fireEvent.click(button);
    expect(apiMocks.writeAgentSessionTerminal).toHaveBeenCalledTimes(1);

    await act(async () => {
      writePending.resolve({ ok: true });
      await Promise.resolve();
    });

    await waitFor(() => expect(button).toBeEnabled());
    expect(button).not.toHaveAttribute('aria-busy');
  });

  it('命令写入失败时解除 busy 并显示中文错误', async () => {
    apiMocks.writeAgentSessionTerminal.mockRejectedValueOnce(new Error('终端写入失败'));

    renderPanel();

    const button = await screen.findByTestId('terminal-command-test');
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    const error = await screen.findByTestId('terminal-command-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('终端写入失败');
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).not.toHaveAttribute('aria-busy');
  });

  it('无命令时显示空态；orca.yaml 配置无效时显示错误并可重试加载', async () => {
    apiMocks.getAgentSessionCommands.mockResolvedValueOnce(
      makeCommands({ commands: [], source: 'none', configFile: 'orca.yaml' })
    );
    const first = renderPanel();
    expect(await screen.findByTestId('terminal-commands-empty')).toHaveTextContent(
      '当前工作区没有可运行的 orca.yaml 命令（testCommand / runCommand）'
    );
    first.unmount();

    const retryPending = deferred<AgentSessionCommandsResponse>();
    apiMocks.getAgentSessionCommands
      .mockResolvedValueOnce(
        makeCommands({
          commands: [],
          errors: [{ code: 'bad_config_type', message: 'testCommand 必须是字符串' }],
          errorMessage: 'orca.yaml 配置无效：testCommand 必须是字符串'
        })
      )
      .mockReturnValueOnce(retryPending.promise);

    renderPanel();
    const error = await screen.findByTestId('terminal-commands-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('orca.yaml 配置无效：testCommand 必须是字符串');

    fireEvent.click(screen.getByTestId('terminal-commands-retry'));
    expect(screen.getByTestId('terminal-commands-loading')).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.getAgentSessionCommands).toHaveBeenCalledTimes(3);

    await act(async () => {
      retryPending.resolve(makeCommands());
      await Promise.resolve();
    });
    expect(await screen.findByTestId('terminal-command-run')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-commands-error')).not.toBeInTheDocument();
  });

  it('只读模式禁用命令、输入和停止，仅允许 attach 查看', async () => {
    const terminal = makeTerminal();
    apiMocks.listAgentSessionTerminals.mockResolvedValueOnce({
      ok: true,
      terminals: [terminal]
    });
    apiMocks.attachAgentSessionTerminal.mockResolvedValueOnce({
      ok: true,
      terminal,
      terminals: [terminal]
    });

    renderPanel({ readOnly: true });

    const command = await screen.findByTestId('terminal-command-test');
    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中'));
    expect(screen.getByTestId('terminal-readonly-note')).toHaveTextContent('会话已归档，终端只读');
    expect(command).toBeDisabled();
    expect(screen.queryByTestId('terminal-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('terminal-stop')).toBeDisabled();
    expect(screen.queryByTestId('terminal-start')).not.toBeInTheDocument();
    expect(apiMocks.startAgentSessionTerminal).not.toHaveBeenCalled();
    expect(apiMocks.attachAgentSessionTerminal).toHaveBeenCalledWith('sess-1', 'term-1');
  });

  it('只读且无存活终端时显示空态且不自动启动', async () => {
    renderPanel({ readOnly: true });

    const empty = await screen.findByTestId('terminal-empty');
    expect(empty).toHaveTextContent('当前没有可查看的终端会话');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('未启动');
    expect(screen.queryByTestId('terminal-start')).not.toBeInTheDocument();
    expect(apiMocks.startAgentSessionTerminal).not.toHaveBeenCalled();
  });

  it('手动刷新会并行重新加载命令与终端列表并 attach 新终端', async () => {
    const refreshed = makeTerminal({ id: 'term-2' });
    apiMocks.getAgentSessionCommands.mockResolvedValueOnce(
      makeCommands({
        commands: [{ id: 'run', label: '运行项目', command: 'pnpm dev' }]
      })
    );
    apiMocks.listAgentSessionTerminals.mockResolvedValueOnce({
      ok: true,
      terminals: [refreshed]
    });
    apiMocks.attachAgentSessionTerminal.mockResolvedValueOnce({
      ok: true,
      terminal: refreshed,
      terminals: [refreshed]
    });

    renderPanel();
    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中'));

    const refresh = screen.getByTestId('terminal-refresh');
    fireEvent.click(refresh);
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('terminal-commands-loading')).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.getAgentSessionCommands).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionTerminals).toHaveBeenCalledTimes(2);

    await waitFor(() =>
      expect(apiMocks.attachAgentSessionTerminal).toHaveBeenCalledWith('sess-1', 'term-2')
    );
    expect(await screen.findByTestId('terminal-command-run')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中'));
    expect(screen.getByTestId('terminal-output')).toHaveTextContent('');
  });

  it('输入回车发送并清空，发送中防重复，失败时保留文本并显示中文错误', async () => {
    const firstSend = deferred<{ ok?: boolean }>();
    apiMocks.writeAgentSessionTerminal
      .mockReturnValueOnce(firstSend.promise)
      .mockRejectedValueOnce(new Error(''));

    renderPanel();

    const input = (await screen.findByTestId('terminal-input')) as HTMLTextAreaElement;
    const send = screen.getByTestId('terminal-send');
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveAttribute('placeholder', '输入命令后回车发送…');
    expect(send).toBeDisabled();

    fireEvent.change(input, { target: { value: 'echo hello' } });
    expect(send).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(apiMocks.writeAgentSessionTerminal).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('aria-busy', 'true');
    expect(send).toHaveTextContent('发送中…');
    expect(input).toBeDisabled();
    await waitFor(() =>
      expect(apiMocks.writeAgentSessionTerminal).toHaveBeenCalledWith(
        'sess-1',
        'term-1',
        'echo hello\n'
      )
    );

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(apiMocks.writeAgentSessionTerminal).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstSend.resolve({ ok: true });
      await Promise.resolve();
    });
    await waitFor(() => expect(input).toHaveValue(''));
    expect(input).toBeEnabled();
    expect(send).toBeDisabled();

    fireEvent.change(input, { target: { value: 'bad-command' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const error = await screen.findByTestId('terminal-input-error');
    expect(error).toHaveTextContent('发送终端输入失败，请重试');
    expect(input).toHaveValue('bad-command');
    expect(input).toBeEnabled();
  });

  it('停止终端需要二次确认，处理中禁用，成功后进入 stopped 并可重新启动', async () => {
    const stopPending = deferred<TerminalStopResult>();
    apiMocks.stopAgentSessionTerminal.mockReturnValueOnce(stopPending.promise);

    renderPanel();

    const stopButton = await screen.findByTestId('terminal-stop');
    await waitFor(() => expect(stopButton).toBeEnabled());
    fireEvent.click(stopButton);

    const confirm = screen.getByTestId('terminal-stop-confirm');
    expect(confirm).toHaveTextContent('确认停止终端');
    expect(apiMocks.stopAgentSessionTerminal).not.toHaveBeenCalled();
    expect(stopButton).toBeDisabled();

    fireEvent.click(confirm);
    expect(apiMocks.stopAgentSessionTerminal).toHaveBeenCalledTimes(1);
    expect(apiMocks.stopAgentSessionTerminal).toHaveBeenCalledWith('sess-1', 'term-1');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('正在停止');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');

    fireEvent.click(confirm);
    expect(apiMocks.stopAgentSessionTerminal).toHaveBeenCalledTimes(1);

    await act(async () => {
      stopPending.resolve({
        ok: true,
        alive: false,
        stopped: true,
        stopProof: { confirmed: true }
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('已停止'));
    expect(screen.getByText('终端已停止')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-stop')).not.toBeInTheDocument();
    expect(screen.getByTestId('terminal-start')).toBeEnabled();
  });

  it('停止失败保留运行态错误并可重试，随后恢复轮询', async () => {
    apiMocks.stopAgentSessionTerminal
      .mockRejectedValueOnce({
        code: 'stop_unconfirmed',
        message: '停止未能确认，终端可能仍在运行，请重试'
      })
      .mockResolvedValueOnce({
        ok: true,
        alive: false,
        stopped: true,
        stopProof: { confirmed: true }
      });

    renderPanel();
    const stopButton = await screen.findByTestId('terminal-stop');
    await waitFor(() => expect(stopButton).toBeEnabled());
    fireEvent.click(stopButton);
    fireEvent.click(screen.getByTestId('terminal-stop-confirm'));

    const error = await screen.findByTestId('terminal-stop-error');
    expect(error).toHaveTextContent('停止未能确认，终端可能仍在运行，请重试');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中');
    expect(screen.getByTestId('terminal-stop-confirm')).toBeEnabled();
    await waitFor(() => expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('terminal-stop-confirm'));
    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('已停止'));
    expect(apiMocks.stopAgentSessionTerminal).toHaveBeenCalledTimes(2);
  });

  it('停止后发送输入会自动重启终端并写入新终端', async () => {
    const nextTerminal = makeTerminal({ id: 'term-2' });
    apiMocks.startAgentSessionTerminal
      .mockResolvedValueOnce({
        ok: true,
        terminal: makeTerminal(),
        terminals: [makeTerminal()]
      })
      .mockResolvedValueOnce({
        ok: true,
        terminal: nextTerminal,
        terminals: [nextTerminal]
      });

    renderPanel();
    const stopButton = await screen.findByTestId('terminal-stop');
    await waitFor(() => expect(stopButton).toBeEnabled());
    fireEvent.click(stopButton);
    fireEvent.click(screen.getByTestId('terminal-stop-confirm'));
    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('已停止'));

    const input = screen.getByTestId('terminal-input');
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'echo restart' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(apiMocks.startAgentSessionTerminal).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(apiMocks.writeAgentSessionTerminal).toHaveBeenCalledWith(
        'sess-1',
        'term-2',
        'echo restart\n'
      )
    );
    await waitFor(() => expect(input).toHaveValue(''));
  });

  it('自动启动失败显示中文错误，重试启动恢复轮询', async () => {
    const retryStart = deferred<TerminalStartResult>();
    apiMocks.startAgentSessionTerminal
      .mockRejectedValueOnce({ code: 'workspace_missing', message: '目录不存在' })
      .mockReturnValueOnce(retryStart.promise);

    renderPanel();

    const error = await screen.findByTestId('terminal-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('工作区目录不存在');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('终端不可用');
    expect(screen.getByTestId('terminal-retry')).toBeInTheDocument();
    expect(apiMocks.startAgentSessionTerminal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('terminal-retry'));
    expect(apiMocks.startAgentSessionTerminal).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('正在启动');
    expect(screen.getByTestId('terminal-start')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      retryStart.resolve({
        ok: true,
        terminal: makeTerminal({ id: 'term-2' }),
        terminals: [makeTerminal({ id: 'term-2' })]
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中'));
    await waitFor(() =>
      expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledWith('sess-1', {
        cursor: 0,
        wait: 10,
        terminalId: 'term-2'
      })
    );
  });

  it('读取丢失后显示重连，重连中即时反馈并恢复轮询', async () => {
    const terminal = makeTerminal();
    const reconnectPending = deferred<TerminalStartResult>();
    apiMocks.listAgentSessionTerminals.mockResolvedValueOnce({
      ok: true,
      terminals: [terminal]
    });
    apiMocks.attachAgentSessionTerminal
      .mockResolvedValueOnce({ ok: true, terminal, terminals: [terminal] })
      .mockReturnValueOnce(reconnectPending.promise);
    apiMocks.readAgentSessionTerminal
      .mockRejectedValueOnce({ code: 'terminal_lost', message: 'lost' })
      .mockImplementation(() => new Promise<TerminalReadResult>(() => {}));

    renderPanel();

    const error = await screen.findByTestId('terminal-error');
    expect(error).toHaveTextContent('终端连接已丢失，请重连');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('连接中断');
    const reconnect = screen.getByTestId('terminal-reconnect');

    fireEvent.click(reconnect);
    expect(apiMocks.attachAgentSessionTerminal).toHaveBeenCalledTimes(2);
    expect(apiMocks.attachAgentSessionTerminal).toHaveBeenLastCalledWith('sess-1', 'term-1');
    expect(screen.getByTestId('terminal-status')).toHaveTextContent('正在重连');
    expect(screen.getByTestId('terminal-reconnect')).toBeDisabled();
    expect(screen.getByTestId('terminal-reconnect')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      reconnectPending.resolve({ ok: true, terminal, terminals: [terminal] });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByTestId('terminal-status')).toHaveTextContent('运行中'));
    expect(screen.getByText('已重新连接')).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(2));
  });

  it('复制按钮展示复制中、已复制与复制失败反馈', async () => {
    const terminal = makeTerminal();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const firstCopy = deferred<void>();
    const writeText = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(firstCopy.promise)
      .mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });

    try {
      apiMocks.listAgentSessionTerminals.mockResolvedValueOnce({
        ok: true,
        terminals: [terminal]
      });
      apiMocks.attachAgentSessionTerminal.mockResolvedValueOnce({
        ok: true,
        terminal,
        terminals: [terminal]
      });
      apiMocks.readAgentSessionTerminal
        .mockResolvedValueOnce({
          ok: true,
          terminal: makeChunk({
            cursor: 6,
            data: encodeTerminalText('READY\n')
          })
        })
        .mockImplementation(() => new Promise<TerminalReadResult>(() => {}));

      renderPanel();
      await waitFor(() => expect(screen.getByTestId('terminal-output')).toHaveTextContent('READY'));

      const copy = screen.getByTestId('terminal-copy');
      fireEvent.click(copy);
      expect(copy).toBeDisabled();
      expect(copy).toHaveAttribute('aria-busy', 'true');
      expect(copy).toHaveTextContent('复制中…');
      expect(writeText).toHaveBeenCalledWith('READY\n');
      fireEvent.click(copy);
      expect(writeText).toHaveBeenCalledTimes(1);

      await act(async () => {
        firstCopy.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(copy).toHaveTextContent('已复制'));
      expect(copy).toBeEnabled();

      fireEvent.click(copy);
      const failure = await screen.findByText('复制失败');
      expect(failure).toBeInTheDocument();
      expect(copy).toBeEnabled();
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: undefined
        });
      }
    }
  });

  it('关闭与 Escape 调用 onClose，关闭后返回 null 且停止后续轮询', async () => {
    apiMocks.readAgentSessionTerminal.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        terminal: makeChunk({ cursor: 1, data: '', reset: false, alive: true })
      })
    );
    const onClose = vi.fn();
    const view = renderPanel({ onClose });

    await waitFor(() => expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalled());
    await waitFor(
      () => expect(apiMocks.readAgentSessionTerminal.mock.calls.length).toBeGreaterThanOrEqual(2),
      { timeout: 1000 }
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('terminal-panel-close'));
    expect(onClose).toHaveBeenCalledTimes(2);

    const callsAtClose = apiMocks.readAgentSessionTerminal.mock.calls.length;
    view.rerender(<MainSessionTerminalPanel {...view.props} open={false} />);
    expect(screen.queryByTestId('main-session-terminal-panel')).not.toBeInTheDocument();
    await new Promise((resolve) => window.setTimeout(resolve, 220));
    expect(apiMocks.readAgentSessionTerminal).toHaveBeenCalledTimes(callsAtClose);
  });
});
