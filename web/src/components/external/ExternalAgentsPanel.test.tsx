import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalAgentsPanel, type ExternalAgentsPanelProps } from './ExternalAgentsPanel';
import type {
  ExternalA2AInfo,
  ExternalAgentInfo,
  ExternalAgentInvite,
  ExternalAgentTask,
  ExternalTunnelStatus
} from './externalAgentsUtils';

function makeTunnel(overrides: Partial<ExternalTunnelStatus> = {}): ExternalTunnelStatus {
  return {
    running: false,
    url: '',
    port: 8790,
    available: true,
    ...overrides
  };
}

function makeA2A(overrides: Partial<ExternalA2AInfo> = {}): ExternalA2AInfo {
  return {
    enabled: true,
    key: 'secret-key',
    cardUrl: 'http://127.0.0.1:8790/.well-known/agent-card.json',
    endpointUrl: 'http://127.0.0.1:8790/a2a?key=secret-key',
    ...overrides
  };
}

function makeAgent(overrides: Partial<ExternalAgentInfo> = {}): ExternalAgentInfo {
  return {
    id: 'agent-1',
    name: '小助手',
    status: 'online',
    ...overrides
  };
}

function makeInvite(overrides: Partial<ExternalAgentInvite> = {}): ExternalAgentInvite {
  return {
    id: 'invite-1',
    status: 'pending',
    createdAt: '2026-12-20T09:00:00.000Z',
    expiresAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  };
}

function makeTask(overrides: Partial<ExternalAgentTask> = {}): ExternalAgentTask {
  return {
    id: 'task-1',
    agentId: 'agent-1',
    title: '任务',
    prompt: '说明',
    status: 'queued',
    createdAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  };
}

function renderPanel(overrides: Partial<ExternalAgentsPanelProps> = {}) {
  const onClose = overrides.onClose ?? vi.fn();
  const onRefresh = overrides.onRefresh ?? vi.fn();
  const onGenerateInvite = overrides.onGenerateInvite ?? vi.fn().mockResolvedValue(undefined);
  const onRevokeInvite = overrides.onRevokeInvite ?? vi.fn().mockResolvedValue(undefined);
  const onRemoveAgent = overrides.onRemoveAgent ?? vi.fn().mockResolvedValue(undefined);
  const onDispatchTask = overrides.onDispatchTask ?? vi.fn().mockResolvedValue(undefined);
  const onAckTask = overrides.onAckTask ?? vi.fn().mockResolvedValue(undefined);
  const props: ExternalAgentsPanelProps = {
    open: true,
    status: { running: true, host: '127.0.0.1', port: 8790, baseUrl: 'http://127.0.0.1:8790' },
    agents: [],
    invites: [],
    tasks: [],
    instruction: '',
    activeInvite: null,
    loading: false,
    error: '',
    busy: false,
    ...overrides,
    onClose,
    onRefresh,
    onGenerateInvite,
    onRevokeInvite,
    onRemoveAgent,
    onDispatchTask,
    onAckTask
  };
  const view = render(<ExternalAgentsPanel {...props} />);
  return {
    ...view,
    props,
    onClose,
    onRefresh,
    onGenerateInvite,
    onRevokeInvite,
    onRemoveAgent,
    onDispatchTask,
    onAckTask
  };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('ExternalAgentsPanel', () => {
  it('renders nothing while closed', () => {
    renderPanel({ open: false });

    expect(screen.queryByTestId('external-agents-modal')).not.toBeInTheDocument();
  });

  it('renders the modal header, description and close callback', () => {
    const { onClose } = renderPanel();

    const dialog = screen.getByTestId('external-agents-modal');
    expect(dialog).toHaveAttribute('role', 'dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('heading', { name: '添加外部 Agent' })).toBeInTheDocument();
    expect(
      screen.getByText('生成一段接入指令发给朋友的 Agent，接入后就能给它派任务。')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '关闭外部 Agent 面板' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows loading, error with retry, and the stopped-service notice', () => {
    const onRefresh = vi.fn();
    const view = renderPanel({ loading: true, error: '加载外部 Agent 失败', onRefresh });

    expect(screen.getByText('加载中…')).toBeInTheDocument();
    const alert = screen.getByTestId('external-agents-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('加载外部 Agent 失败');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('external-agents-stopped')).not.toBeInTheDocument();

    view.rerender(
      <ExternalAgentsPanel
        {...view.props}
        loading={false}
        error=""
        status={{ running: false }}
        onRefresh={onRefresh}
      />
    );
    expect(
      screen.getByText('对外接入服务未启动（端口可能被占用，请检查 AO_EXTERNAL_AGENTS_PORT）')
    ).toBeInTheDocument();

    view.rerender(
      <ExternalAgentsPanel
        {...view.props}
        loading={true}
        agents={[makeAgent()]}
        status={{ running: true }}
      />
    );
    expect(screen.queryByText('加载中…')).not.toBeInTheDocument();
    expect(screen.queryByTestId('external-agents-stopped')).not.toBeInTheDocument();
  });

  it('generates invites with an optional trimmed baseUrl and disables while busy', () => {
    const onGenerateInvite = vi.fn().mockResolvedValue(undefined);
    const view = renderPanel({ onGenerateInvite });

    const input = screen.getByPlaceholderText(
      '对外接入地址（可选，如 http://192.168.1.5:8790 或你的隧道地址）'
    );
    const button = screen.getByRole('button', { name: '生成接入码' });
    expect(button).toBeEnabled();

    fireEvent.change(input, { target: { value: '  http://192.168.1.5:8790  ' } });
    fireEvent.click(button);
    expect(onGenerateInvite).toHaveBeenCalledTimes(1);
    expect(onGenerateInvite).toHaveBeenLastCalledWith('http://192.168.1.5:8790');

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(button);
    expect(onGenerateInvite).toHaveBeenCalledTimes(2);
    expect(onGenerateInvite).toHaveBeenLastCalledWith(undefined);

    view.rerender(<ExternalAgentsPanel {...view.props} busy onGenerateInvite={onGenerateInvite} />);
    expect(screen.getByRole('button', { name: '生成接入码' })).toBeDisabled();
  });

  it('shows the instruction, copies it with copyText, and resets the copied label', async () => {
    vi.useFakeTimers();
    try {
      const copyText = vi.fn().mockResolvedValue(undefined);
      renderPanel({ instruction: 'curl -fsSL http://127.0.0.1:8790/join/abc', copyText });

      const pre = screen.getByTestId('external-agents-instruction');
      expect(pre.tagName).toBe('PRE');
      expect(pre).toHaveTextContent('curl -fsSL http://127.0.0.1:8790/join/abc');

      const copyButton = screen.getByRole('button', { name: '复制指令' });
      await act(async () => {
        fireEvent.click(copyButton);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(copyText).toHaveBeenCalledTimes(1);
      expect(copyText).toHaveBeenCalledWith('curl -fsSL http://127.0.0.1:8790/join/abc');
      expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();

      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByRole('button', { name: '复制指令' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses navigator.clipboard by default and does not throw on failure', async () => {
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });
    try {
      renderPanel({ instruction: 'join-command' });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '复制指令' }));
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith('join-command');
      expect(await screen.findByRole('button', { name: '已复制' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: originalClipboard,
        configurable: true
      });
    }
  });

  it('renders the active invite status and revokes pending invites only', () => {
    const onRevokeInvite = vi.fn().mockResolvedValue(undefined);
    const pendingInvite = makeInvite({
      id: 'invite-pending',
      status: 'pending',
      expiresAt: '2026-12-20T12:30:00.000Z'
    });
    const view = renderPanel({
      instruction: 'join-command',
      activeInvite: pendingInvite,
      invites: [pendingInvite],
      onRevokeInvite
    });

    const status = screen.getByTestId('external-invite-status');
    expect(status).toHaveTextContent('等待接入…');
    expect(status).toHaveTextContent('2026-12-20 12:30');
    const revoke = screen.getByRole('button', { name: '撤销' });
    fireEvent.click(revoke);
    expect(onRevokeInvite).toHaveBeenCalledTimes(1);
    expect(onRevokeInvite).toHaveBeenCalledWith('invite-pending');

    const claimedInvite = makeInvite({ id: 'invite-claimed', status: 'claimed' });
    view.rerender(
      <ExternalAgentsPanel
        {...view.props}
        activeInvite={claimedInvite}
        onRevokeInvite={onRevokeInvite}
      />
    );
    expect(screen.getByTestId('external-invite-status')).toHaveTextContent('已接入');
    expect(screen.queryByRole('button', { name: '撤销' })).not.toBeInTheDocument();
  });

  it('lists external agents with status, note, capabilities, heartbeat and remove action', () => {
    const onRemoveAgent = vi.fn().mockResolvedValue(undefined);
    const online = makeAgent({
      id: 'agent-online',
      name: '小助手',
      status: 'online',
      note: '朋友的电脑',
      capabilities: ['shell', 'fetch'],
      lastSeenAt: '2026-12-20T10:05:00.000Z'
    });
    const offline = makeAgent({
      id: 'agent-offline',
      name: '离线助手',
      status: 'offline'
    });
    renderPanel({ agents: [online, offline], onRemoveAgent });

    const rows = screen.getAllByTestId('external-agent-row');
    expect(rows).toHaveLength(2);

    const first = rows[0];
    expect(within(first).getByText('小助手')).toBeInTheDocument();
    expect(within(first).getByTestId('external-agent-status')).toHaveTextContent('在线');
    expect(within(first).getByText('朋友的电脑')).toBeInTheDocument();
    expect(within(first).getByText('shell')).toBeInTheDocument();
    expect(within(first).getByText('fetch')).toBeInTheDocument();
    expect(within(first).getByText('最近心跳 2026-12-20 10:05')).toBeInTheDocument();

    const second = rows[1];
    expect(within(second).getByText('离线助手')).toBeInTheDocument();
    expect(within(second).getByTestId('external-agent-status')).toHaveTextContent('离线');

    fireEvent.click(within(first).getByRole('button', { name: '移除' }));
    expect(onRemoveAgent).toHaveBeenCalledTimes(1);
    expect(onRemoveAgent).toHaveBeenCalledWith('agent-online');
  });

  it('shows the empty agents state', () => {
    renderPanel();

    expect(screen.getByText('还没有外部 Agent 接入')).toBeInTheDocument();
  });

  it('validates the task draft and dispatches the selected agent then clears the form', async () => {
    const onDispatchTask = vi.fn().mockResolvedValue(undefined);
    const agents = [
      makeAgent({ id: 'agent-1', name: '小助手' }),
      makeAgent({ id: 'agent-2', name: '另一个助手' })
    ];
    renderPanel({ agents, onDispatchTask });

    const select = screen.getByLabelText('选择外部 Agent') as HTMLSelectElement;
    expect(select.value).toBe('agent-1');
    expect(within(select).getAllByRole('option')).toHaveLength(2);

    const titleInput = screen.getByPlaceholderText('任务标题（可选）');
    const promptInput = screen.getByPlaceholderText('任务说明：告诉对方 Agent 要做什么…');
    const submit = screen.getByRole('button', { name: '派发任务' });

    expect(promptInput).toHaveAttribute('maxlength', '8000');
    expect(submit).toBeDisabled();
    expect(screen.getByText('任务说明不能为空')).toBeInTheDocument();

    fireEvent.change(titleInput, { target: { value: '写一首诗' } });
    fireEvent.change(promptInput, { target: { value: '请回复一首关于秋天的四行短诗' } });
    expect(screen.queryByText('任务说明不能为空')).not.toBeInTheDocument();
    expect(submit).toBeEnabled();

    await act(async () => {
      fireEvent.click(submit);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onDispatchTask).toHaveBeenCalledTimes(1);
    expect(onDispatchTask).toHaveBeenCalledWith({
      agentId: 'agent-1',
      title: '写一首诗',
      prompt: '请回复一首关于秋天的四行短诗'
    });
    await waitFor(() => expect(titleInput).toHaveValue(''));
    expect(promptInput).toHaveValue('');

    fireEvent.change(select, { target: { value: 'agent-2' } });
    fireEvent.change(titleInput, { target: { value: 'a'.repeat(121) } });
    fireEvent.change(promptInput, { target: { value: '做事' } });
    expect(screen.getByText('任务标题不能超过 120 字')).toBeInTheDocument();
    expect(submit).toBeDisabled();

    fireEvent.change(titleInput, { target: { value: '第二个任务' } });
    await act(async () => {
      fireEvent.click(submit);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onDispatchTask).toHaveBeenCalledTimes(2);
    expect(onDispatchTask).toHaveBeenLastCalledWith({
      agentId: 'agent-2',
      title: '第二个任务',
      prompt: '做事'
    });
  });

  it('shows an empty option and disables dispatch when there are no agents', () => {
    renderPanel();

    const select = screen.getByLabelText('选择外部 Agent') as HTMLSelectElement;
    const options = within(select).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveValue('');
    expect(screen.getByText('请选择外部 Agent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '派发任务' })).toBeDisabled();
  });

  it('renders sorted tasks, results, unacknowledged badges and ack actions', () => {
    const onAckTask = vi.fn().mockResolvedValue(undefined);
    const agents = [makeAgent({ id: 'agent-1', name: '小助手' })];
    const tasks = [
      makeTask({
        id: 'task-old',
        agentId: 'agent-1',
        title: '旧任务',
        status: 'completed',
        createdAt: '2026-12-20T09:00:00.000Z',
        acknowledgedAt: '2026-12-20T09:30:00.000Z',
        result: { ok: true, output: 'old output' }
      }),
      makeTask({
        id: 'task-failed',
        agentId: 'missing-agent',
        title: '失败任务',
        status: 'failed',
        createdAt: '2026-12-20T10:00:00.000Z',
        result: { ok: false, output: 'boom' }
      }),
      makeTask({
        id: 'task-new',
        agentId: 'agent-1',
        title: '新任务',
        status: 'completed',
        createdAt: '2026-12-20T12:00:00.000Z',
        completedAt: '2026-12-20T12:05:00.000Z',
        result: { ok: true, output: 'EXTERNAL_AGENT_DONE\n诗' }
      }),
      makeTask({
        id: 'task-running',
        agentId: 'agent-1',
        title: '执行中的任务',
        status: 'running',
        createdAt: '2026-12-20T11:00:00.000Z'
      })
    ];
    renderPanel({ agents, tasks, onAckTask });

    const rows = screen.getAllByTestId('external-task-row');
    expect(rows.map((row) => row.getAttribute('data-task-id'))).toEqual([
      'task-new',
      'task-running',
      'task-failed',
      'task-old'
    ]);

    const newest = rows[0];
    expect(within(newest).getByText('新任务')).toBeInTheDocument();
    expect(within(newest).getByText('小助手')).toBeInTheDocument();
    expect(within(newest).getByTestId('external-task-status')).toHaveTextContent('已完成');
    expect(within(newest).getByText('2026-12-20 12:00')).toBeInTheDocument();
    expect(within(newest).getByTestId('external-task-output')).toHaveTextContent(
      'EXTERNAL_AGENT_DONE'
    );
    expect(within(newest).getByTestId('external-task-output').tagName).toBe('PRE');
    expect(within(newest).getByText('未确认')).toBeInTheDocument();
    const ackButton = within(newest).getByRole('button', { name: '知道了' });
    fireEvent.click(ackButton);
    expect(onAckTask).toHaveBeenCalledTimes(1);
    expect(onAckTask).toHaveBeenCalledWith('task-new');

    const running = rows[1];
    expect(within(running).getByTestId('external-task-status')).toHaveTextContent('执行中');
    expect(within(running).queryByTestId('external-task-output')).not.toBeInTheDocument();
    expect(within(running).queryByText('未确认')).not.toBeInTheDocument();
    expect(within(running).queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();

    const failed = rows[2];
    expect(within(failed).getByText('失败任务')).toBeInTheDocument();
    expect(within(failed).getByText('未知 Agent')).toBeInTheDocument();
    expect(within(failed).getByTestId('external-task-status')).toHaveTextContent('失败');
    expect(within(failed).getByTestId('external-task-output')).toHaveTextContent('boom');
    expect(within(failed).getByText('未确认')).toBeInTheDocument();
    expect(within(failed).getByRole('button', { name: '知道了' })).toBeInTheDocument();

    const old = rows[3];
    expect(within(old).getByTestId('external-task-status')).toHaveTextContent('已完成');
    expect(within(old).getByTestId('external-task-output')).toHaveTextContent('old output');
    expect(within(old).queryByText('未确认')).not.toBeInTheDocument();
    expect(within(old).queryByRole('button', { name: '知道了' })).not.toBeInTheDocument();
  });

  it('shows the empty tasks state', () => {
    renderPanel();

    expect(screen.getByText('还没有任务')).toBeInTheDocument();
  });

  it('omits the tunnel and A2A sections when no tunnel props are provided', () => {
    renderPanel();

    expect(screen.queryByTestId('external-tunnel-status')).not.toBeInTheDocument();
    expect(screen.queryByTestId('external-tunnel-start')).not.toBeInTheDocument();
    expect(screen.queryByTestId('external-a2a-info')).not.toBeInTheDocument();
  });

  it('shows the stopped tunnel state and starts the tunnel on click', () => {
    const onStartTunnel = vi.fn();
    renderPanel({
      tunnel: makeTunnel(),
      a2a: makeA2A({ enabled: false }),
      onStartTunnel,
      onStopTunnel: vi.fn()
    });

    expect(screen.getByTestId('external-tunnel-status')).toHaveTextContent('公网入口：未开启');
    const start = screen.getByTestId('external-tunnel-start');
    expect(start).toHaveTextContent('开启公网入口');
    expect(start).toBeEnabled();
    expect(screen.queryByTestId('external-tunnel-stop')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        '开启后接入指令自动使用公网地址，朋友无需同一网络；关闭即断开公网入口（管理接口仍仅本机可用）'
      )
    ).toBeInTheDocument();

    fireEvent.click(start);
    expect(onStartTunnel).toHaveBeenCalledTimes(1);
  });

  it('shows 开启中… and disables start while tunnelBusy', () => {
    renderPanel({
      tunnel: makeTunnel(),
      tunnelBusy: true,
      onStartTunnel: vi.fn()
    });

    expect(screen.getByTestId('external-tunnel-status')).toHaveTextContent('开启中…');
    expect(screen.getByTestId('external-tunnel-start')).toBeDisabled();
  });

  it('shows the running tunnel url, copies it and stops the tunnel', async () => {
    vi.useFakeTimers();
    try {
      const onStartTunnel = vi.fn();
      const onStopTunnel = vi.fn();
      const copyText = vi.fn().mockResolvedValue(undefined);
      renderPanel({
        tunnel: makeTunnel({ running: true, url: 'https://abc.trycloudflare.com' }),
        onStartTunnel,
        onStopTunnel,
        copyText
      });

      const status = screen.getByTestId('external-tunnel-status');
      expect(status).toHaveTextContent('公网入口：已开启 https://abc.trycloudflare.com');
      expect(screen.getByTestId('external-tunnel-url')).toHaveTextContent(
        'https://abc.trycloudflare.com'
      );
      expect(screen.getByTestId('external-tunnel-start')).toBeDisabled();

      const stop = screen.getByTestId('external-tunnel-stop');
      expect(stop).toHaveTextContent('关闭公网入口');
      fireEvent.click(stop);
      expect(onStopTunnel).toHaveBeenCalledTimes(1);

      const copyButton = screen.getByRole('button', { name: '复制公网地址' });
      await act(async () => {
        fireEvent.click(copyButton);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(copyText).toHaveBeenCalledWith('https://abc.trycloudflare.com');
      expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByRole('button', { name: '复制公网地址' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the localhost.run provider badge when the tunnel runs via localhost_run', () => {
    renderPanel({
      tunnel: makeTunnel({
        running: true,
        url: 'https://abc.lhr.life',
        provider: 'localhost_run'
      }),
      onStartTunnel: vi.fn(),
      onStopTunnel: vi.fn()
    });

    const badge = screen.getByTestId('external-tunnel-provider');
    expect(badge).toHaveTextContent('来源：localhost.run');
    expect(badge).toHaveTextContent('localhost.run');
  });

  it('shows the cloudflared provider badge when the tunnel runs via cloudflared', () => {
    renderPanel({
      tunnel: makeTunnel({
        running: true,
        url: 'https://abc.trycloudflare.com',
        provider: 'cloudflared'
      }),
      onStartTunnel: vi.fn(),
      onStopTunnel: vi.fn()
    });

    expect(screen.getByTestId('external-tunnel-provider')).toHaveTextContent('来源：cloudflared');
  });

  it('omits the provider badge when the tunnel is stopped or has no known provider', () => {
    const view = renderPanel({
      tunnel: makeTunnel({ running: false, provider: 'localhost_run' }),
      onStartTunnel: vi.fn()
    });
    expect(screen.queryByTestId('external-tunnel-provider')).not.toBeInTheDocument();

    view.rerender(
      <ExternalAgentsPanel
        {...view.props}
        tunnel={makeTunnel({ running: true, url: 'https://abc.trycloudflare.com' })}
        onStartTunnel={vi.fn()}
      />
    );
    expect(screen.queryByTestId('external-tunnel-provider')).not.toBeInTheDocument();

    view.rerender(
      <ExternalAgentsPanel
        {...view.props}
        tunnel={makeTunnel({
          running: true,
          url: 'https://abc.trycloudflare.com',
          provider: 'unknown-provider'
        })}
        onStartTunnel={vi.fn()}
      />
    );
    expect(screen.queryByTestId('external-tunnel-provider')).not.toBeInTheDocument();
  });

  it('shows tunnel errors and the cloudflared unavailable hint', () => {
    renderPanel({
      tunnel: makeTunnel({ available: false }),
      tunnelError: '未检测到 cloudflared',
      onStartTunnel: vi.fn()
    });

    expect(screen.getByTestId('external-tunnel-error')).toHaveTextContent('未检测到 cloudflared');
    expect(
      screen.getByText(
        '未检测到 cloudflared，点击开启会自动下载（或设置 AGENT_OFFICE_CLOUDFLARED_BIN）'
      )
    ).toBeInTheDocument();
  });

  it('renders A2A card and endpoint urls with copy buttons', async () => {
    const copyText = vi.fn().mockResolvedValue(undefined);
    const a2a = makeA2A({
      cardUrl: 'https://abc.trycloudflare.com/.well-known/agent-card.json',
      endpointUrl: 'https://abc.trycloudflare.com/a2a?key=secret-key'
    });
    renderPanel({
      tunnel: makeTunnel({ running: true, url: 'https://abc.trycloudflare.com' }),
      a2a,
      onStartTunnel: vi.fn(),
      copyText
    });

    const info = screen.getByTestId('external-a2a-info');
    expect(info).toHaveTextContent('https://abc.trycloudflare.com/.well-known/agent-card.json');
    expect(info).toHaveTextContent('https://abc.trycloudflare.com/a2a?key=secret-key');
    expect(info).toHaveTextContent('其他支持 A2A 的 Agent 可用此 Card 调用已接入的外部 Agent');

    await act(async () => {
      fireEvent.click(screen.getByTestId('external-copy-a2a-card'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(copyText).toHaveBeenLastCalledWith(
      'https://abc.trycloudflare.com/.well-known/agent-card.json'
    );
    expect(screen.getByTestId('external-copy-a2a-card')).toHaveTextContent('已复制');

    await act(async () => {
      fireEvent.click(screen.getByTestId('external-copy-a2a-endpoint'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(copyText).toHaveBeenLastCalledWith('https://abc.trycloudflare.com/a2a?key=secret-key');
    expect(screen.getByTestId('external-copy-a2a-endpoint')).toHaveTextContent('已复制');
  });

  it('disables mutation buttons while externally busy', () => {
    renderPanel({
      busy: true,
      agents: [makeAgent()],
      instruction: 'join-command',
      activeInvite: makeInvite(),
      tasks: [makeTask({ status: 'completed', result: { ok: true, output: 'done' } })]
    });

    expect(screen.getByRole('button', { name: '生成接入码' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '撤销' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '移除' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '知道了' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '派发任务' })).toBeDisabled();
  });
});
