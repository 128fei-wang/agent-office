import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentRuntimeInfo,
  AgentSessionAgentsResponse,
  ProviderConfigureResponse,
  ProviderInfo,
  ProviderTestResponse
} from '../../api/types';
import { MainSessionSetupPanel } from './MainSessionSetupPanel';

const apiMocks = vi.hoisted(() => ({
  listAgentSessionAgents: vi.fn(),
  listProviders: vi.fn(),
  configureProvider: vi.fn(),
  testProvider: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

const SECRET_FROM_PROVIDER = 'TEST_ONLY_PROVIDER_SECRET';
const SECRET_INPUT = 'TEST_ONLY_INPUT_KEY';

const baseAgents: AgentRuntimeInfo[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    found: true,
    available: true,
    version: '2.1.0',
    path: '/Users/alice/.local/bin/claude',
    reason: ''
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    found: false,
    available: false,
    reason: '未检测到 Codex CLI（codex）。请先安装并登录后点击刷新检查。'
  }
];

const baseProviders: ProviderInfo[] = [
  {
    id: 'anthropic',
    name: 'Claude',
    configured: true,
    keySource: 'file',
    model: 'claude-sonnet-test',
    baseUrl: 'https://api.anthropic.com/v1',
    authType: 'x-api-key',
    keyOptional: false,
    note: 'Anthropic Messages API',
    apiKey: SECRET_FROM_PROVIDER
  },
  {
    id: 'openai',
    name: 'OpenAI',
    configured: true,
    detected: true,
    keySource: 'environment',
    model: 'gpt-test',
    baseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    keyOptional: false,
    note: 'OpenAI Chat Completions'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    configured: false,
    keySource: '',
    model: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    authType: 'bearer',
    keyOptional: false
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    configured: true,
    keySource: 'none',
    model: 'nvidia-test',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    authType: 'bearer',
    keyOptional: true
  }
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockAgentResponse(agents: AgentRuntimeInfo[] = baseAgents): AgentSessionAgentsResponse {
  return { ok: true, agents, defaultAgentKind: 'claude' };
}

function mockProviders(providers: ProviderInfo[] = baseProviders) {
  apiMocks.listProviders.mockResolvedValue({ providers });
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.listAgentSessionAgents.mockResolvedValue(mockAgentResponse());
  mockProviders();
  apiMocks.configureProvider.mockImplementation(
    (providerId: string, body: Record<string, unknown>) => {
      const existing =
        baseProviders.find((provider) => provider.id === providerId) || baseProviders[0];
      const updated: ProviderInfo = {
        ...existing,
        model: typeof body.model === 'string' && body.model ? body.model : existing.model,
        configured: body.clearKey ? false : existing.configured
      };
      return Promise.resolve({ ok: true, provider: updated });
    }
  );
  apiMocks.testProvider.mockResolvedValue({
    ok: true,
    provider: 'anthropic',
    model: 'claude-sonnet-test',
    text: 'OK'
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('MainSessionSetupPanel', () => {
  it('open=false 时不渲染弹窗，也不请求 Agent 或 Provider', () => {
    const view = render(<MainSessionSetupPanel open={false} onClose={vi.fn()} />);

    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMocks.listAgentSessionAgents).not.toHaveBeenCalled();
    expect(apiMocks.listProviders).not.toHaveBeenCalled();
  });

  it('打开后立即聚焦首个控件，并行加载 Agent 与 Provider 并展示脱敏状态', async () => {
    const agentsRequest = deferred<AgentSessionAgentsResponse>();
    const providersRequest = deferred<{ providers: ProviderInfo[] }>();
    apiMocks.listAgentSessionAgents.mockReturnValue(agentsRequest.promise);
    apiMocks.listProviders.mockReturnValue(providersRequest.promise);

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: '主会话设置' })).toBeInTheDocument();
    expect(screen.getByTestId('setup-close')).toHaveFocus();
    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledWith(true);
    expect(apiMocks.listProviders).toHaveBeenCalledTimes(1);

    const refresh = screen.getByTestId('setup-refresh-agents');
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('检测中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('正在检测本机 Agent…')).toHaveAttribute('role', 'status');
    expect(screen.getByText('正在加载 Provider…')).toHaveAttribute('role', 'status');

    await act(async () => {
      agentsRequest.resolve(mockAgentResponse());
      providersRequest.resolve({ providers: baseProviders });
    });

    const claudeCard = await screen.findByTestId('setup-agent-claude');
    const codexCard = screen.getByTestId('setup-agent-codex');
    expect(within(claudeCard).getByText('可用')).toBeInTheDocument();
    expect(within(claudeCard).getByText('2.1.0')).toBeInTheDocument();
    expect(within(claudeCard).getByText('~/.local/bin/claude')).toBeInTheDocument();
    expect(claudeCard).not.toHaveTextContent('/Users/alice');
    expect(within(codexCard).getByText('未安装')).toBeInTheDocument();

    const anthropic = screen.getByTestId('setup-provider-anthropic');
    const openai = screen.getByTestId('setup-provider-openai');
    const deepseek = screen.getByTestId('setup-provider-deepseek');
    const nvidia = screen.getByTestId('setup-provider-nvidia');
    expect(anthropic).toHaveAttribute('aria-pressed', 'true');
    expect(within(anthropic).getByText('已配置 API Key')).toBeInTheDocument();
    expect(within(anthropic).getByText('claude-sonnet-test')).toBeInTheDocument();
    expect(anthropic).toHaveTextContent('API Key：***（已保存，不回显）');
    expect(within(openai).getByText('已检测环境变量')).toBeInTheDocument();
    expect(within(deepseek).getByText('未配置')).toBeInTheDocument();
    expect(within(nvidia).getByText('仅需 Base URL')).toBeInTheDocument();
    expect(within(nvidia).getByText('可选')).toBeInTheDocument();

    expect(screen.getByTestId('setup-api-key')).toHaveAttribute('placeholder', '留空保持现有密钥');
    expect(screen.getByTestId('setup-base-url')).toHaveAttribute(
      'placeholder',
      'https://api.anthropic.com/v1'
    );
    expect(screen.getByTestId('setup-model')).toHaveAttribute('placeholder', 'claude-sonnet-test');
    expect(document.body.textContent).not.toContain(SECRET_FROM_PROVIDER);
  });

  it('Agent 检测失败显示中文错误，刷新期间禁用防重复并可重试成功', async () => {
    const retryRequest = deferred<AgentSessionAgentsResponse>();
    apiMocks.listAgentSessionAgents
      .mockRejectedValueOnce({ status: 503, code: 'detect_failed', message: 'HTTP 503' })
      .mockReturnValueOnce(retryRequest.promise);

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const alert = await screen.findByTestId('setup-agent-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('刷新 Agent 状态失败，请重试');
    expect(alert).not.toHaveTextContent('HTTP 503');

    const refresh = screen.getByTestId('setup-refresh-agents');
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);

    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('检测中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(refresh);
    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledTimes(2);

    await act(async () => {
      retryRequest.resolve(mockAgentResponse());
    });

    await screen.findByTestId('setup-agent-claude');
    expect(screen.queryByTestId('setup-agent-error')).not.toBeInTheDocument();
    expect(apiMocks.listAgentSessionAgents).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId('setup-refresh-agents')).toHaveTextContent('刷新检测');
  });

  it('不可用 Agent 展示状态、中文原因与安装登录刷新引导', async () => {
    apiMocks.listAgentSessionAgents.mockResolvedValue(
      mockAgentResponse([
        baseAgents[0],
        {
          id: 'codex',
          name: 'Codex CLI',
          found: true,
          available: false,
          reason: '尚未登录 Codex CLI'
        }
      ])
    );

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);

    const codex = await screen.findByTestId('setup-agent-codex');
    expect(within(codex).getByText('不可用')).toBeInTheDocument();
    expect(within(codex).getByText('尚未登录 Codex CLI')).toBeInTheDocument();
    expect(document.body).toHaveTextContent(
      '请安装官方 Claude Code 或 Codex CLI 并完成登录，然后点击「刷新检测」'
    );
    expect(document.body).toHaveTextContent('本面板不会执行安装或登录命令');
  });

  it('Provider 列表为空时显示中文空态并可重试', async () => {
    apiMocks.listProviders
      .mockResolvedValueOnce({ providers: [] })
      .mockResolvedValueOnce({ providers: baseProviders });

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);

    const empty = await screen.findByTestId('setup-provider-empty');
    expect(empty).toHaveTextContent('暂未发现可用 Provider');
    expect(screen.queryByTestId('setup-provider-form')).not.toBeInTheDocument();

    fireEvent.click(within(empty).getByTestId('setup-provider-retry'));

    await screen.findByTestId('setup-provider-anthropic');
    expect(apiMocks.listProviders).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('setup-provider-empty')).not.toBeInTheDocument();
  });

  it('Provider 列表加载网络失败显示中文错误并可重试', async () => {
    apiMocks.listProviders
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ providers: baseProviders });

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);

    const alert = await screen.findByTestId('setup-provider-list-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('网络连接失败，请检查本地服务后重试');
    expect(alert).not.toHaveTextContent('Failed to fetch');

    fireEvent.click(screen.getByTestId('setup-provider-retry'));

    await screen.findByTestId('setup-provider-anthropic');
    expect(apiMocks.listProviders).toHaveBeenCalledTimes(2);
  });

  it('选择切换 Provider 时更新占位文案并清空上一个表单输入', async () => {
    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const baseUrl = screen.getByTestId('setup-base-url');
    const model = screen.getByTestId('setup-model');
    fireEvent.change(baseUrl, { target: { value: 'https://anthropic.example.test/v1' } });
    fireEvent.change(model, { target: { value: 'custom-claude' } });

    fireEvent.click(screen.getByTestId('setup-provider-openai'));

    await waitFor(() =>
      expect(screen.getByTestId('setup-provider-openai')).toHaveAttribute('aria-pressed', 'true')
    );
    const form = screen.getByTestId('setup-provider-form');
    expect(within(form).getByRole('heading', { name: 'OpenAI' })).toBeInTheDocument();
    expect(screen.getByTestId('setup-api-key')).toHaveAttribute(
      'placeholder',
      '已检测环境变量，留空沿用'
    );
    expect(baseUrl).toHaveValue('');
    expect(model).toHaveValue('');
    expect(baseUrl).toHaveAttribute('placeholder', 'https://api.openai.com/v1');
    expect(model).toHaveAttribute('placeholder', 'gpt-test');

    fireEvent.click(screen.getByTestId('setup-provider-anthropic'));
    await waitFor(() =>
      expect(screen.getByTestId('setup-provider-anthropic')).toHaveAttribute('aria-pressed', 'true')
    );
    expect(screen.getByTestId('setup-api-key')).toHaveAttribute('placeholder', '留空保持现有密钥');
  });

  it('保存并测试提交完整 payload、立即进入 busy、防重复并刷新后回调', async () => {
    const configureRequest = deferred<ProviderConfigureResponse>();
    const updatedProvider: ProviderInfo = {
      ...baseProviders[0],
      model: 'claude-custom',
      configured: true,
      keySource: 'file',
      apiKey: SECRET_FROM_PROVIDER
    };
    apiMocks.listProviders
      .mockResolvedValueOnce({ providers: baseProviders })
      .mockResolvedValueOnce({
        providers: [updatedProvider, ...baseProviders.slice(1)]
      });
    apiMocks.configureProvider.mockReturnValue(configureRequest.promise);
    const onProviderChanged = vi.fn();

    render(<MainSessionSetupPanel open onClose={vi.fn()} onProviderChanged={onProviderChanged} />);
    await screen.findByTestId('setup-provider-form');

    const apiKeyInput = screen.getByTestId('setup-api-key');
    fireEvent.change(apiKeyInput, { target: { value: SECRET_INPUT } });
    fireEvent.change(screen.getByTestId('setup-base-url'), {
      target: { value: 'https://proxy.example.test/v1' }
    });
    fireEvent.change(screen.getByTestId('setup-model'), {
      target: { value: 'claude-custom' }
    });

    const save = screen.getByTestId('setup-save');
    const testButton = screen.getByTestId('setup-test');
    fireEvent.click(save);

    expect(save).toBeDisabled();
    expect(save).toHaveTextContent('保存中…');
    expect(save).toHaveAttribute('aria-busy', 'true');
    expect(testButton).toBeDisabled();
    fireEvent.click(save);
    expect(apiMocks.configureProvider).toHaveBeenCalledTimes(1);
    expect(apiMocks.configureProvider).toHaveBeenCalledWith('anthropic', {
      apiKey: SECRET_INPUT,
      baseUrl: 'https://proxy.example.test/v1',
      model: 'claude-custom'
    });

    await act(async () => {
      configureRequest.resolve({ ok: true, provider: updatedProvider });
    });

    const status = await screen.findByTestId('setup-status-message');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent('配置已保存并测试成功');
    expect(apiMocks.listProviders).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(onProviderChanged).toHaveBeenCalledTimes(1));
    const [providerId, changedProvider] = onProviderChanged.mock.calls[0] as [
      string,
      ProviderInfo | undefined
    ];
    expect(providerId).toBe('anthropic');
    expect(changedProvider).toMatchObject({ id: 'anthropic', model: 'claude-custom' });
    expect(changedProvider).not.toHaveProperty('apiKey');
    expect(JSON.stringify(changedProvider)).not.toContain(SECRET_FROM_PROVIDER);

    expect(apiKeyInput).toHaveValue('');
    expect(save).toBeEnabled();
    expect(save).toHaveTextContent('保存并测试');
    expect(
      within(screen.getByTestId('setup-provider-anthropic')).getByText('claude-custom')
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(SECRET_INPUT);
    expect(document.body.textContent).not.toContain(SECRET_FROM_PROVIDER);
  });

  it('留空保存时不传空 apiKey 或其他空字段', async () => {
    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    fireEvent.click(screen.getByTestId('setup-provider-openai'));
    await waitFor(() =>
      expect(screen.getByTestId('setup-provider-form')).toHaveTextContent('OpenAI')
    );
    fireEvent.click(screen.getByTestId('setup-save'));

    await waitFor(() => expect(apiMocks.configureProvider).toHaveBeenCalledWith('openai', {}));
    const payload = apiMocks.configureProvider.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('apiKey');
    expect(payload).not.toHaveProperty('baseUrl');
    expect(payload).not.toHaveProperty('model');
    await screen.findByTestId('setup-status-message');
  });

  it('保存失败保留输入，网络与 401 均显示中文错误并可重试成功', async () => {
    apiMocks.configureProvider
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(
        Object.assign(new Error('HTTP 401 unauthorized'), {
          status: 401,
          code: 'unauthorized'
        })
      )
      .mockResolvedValueOnce({ ok: true, provider: baseProviders[0] });

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const apiKey = screen.getByTestId('setup-api-key');
    const baseUrl = screen.getByTestId('setup-base-url');
    const model = screen.getByTestId('setup-model');
    fireEvent.change(apiKey, { target: { value: SECRET_INPUT } });
    fireEvent.change(baseUrl, { target: { value: 'https://proxy.example.test/v1' } });
    fireEvent.change(model, { target: { value: 'claude-custom' } });

    fireEvent.click(screen.getByTestId('setup-save'));
    let error = await screen.findByTestId('setup-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('网络连接失败，请检查本地服务后重试');
    expect(error).not.toHaveTextContent(SECRET_INPUT);
    expect(apiKey).toHaveValue(SECRET_INPUT);
    expect(baseUrl).toHaveValue('https://proxy.example.test/v1');
    expect(model).toHaveValue('claude-custom');
    expect(screen.getByTestId('setup-save')).toBeEnabled();
    expect(screen.getByTestId('setup-save')).not.toHaveAttribute('aria-busy');

    fireEvent.click(screen.getByTestId('setup-save'));
    await waitFor(() =>
      expect(screen.getByTestId('setup-error')).toHaveTextContent(
        '认证失败（401），请刷新工作台后重试'
      )
    );
    error = screen.getByTestId('setup-error');
    expect(apiKey).toHaveValue(SECRET_INPUT);
    expect(baseUrl).toHaveValue('https://proxy.example.test/v1');

    fireEvent.click(screen.getByTestId('setup-save'));
    await screen.findByTestId('setup-status-message');
    expect(apiMocks.configureProvider).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('setup-error')).not.toBeInTheDocument();
    expect(apiKey).toHaveValue('');
  });

  it('测试连接期间立即 busy、不发送未保存密钥，成功后清空密钥输入', async () => {
    const testRequest = deferred<ProviderTestResponse>();
    apiMocks.testProvider.mockReturnValue(testRequest.promise);

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const apiKey = screen.getByTestId('setup-api-key');
    fireEvent.change(apiKey, { target: { value: SECRET_INPUT } });
    const testButton = screen.getByTestId('setup-test');
    fireEvent.click(testButton);

    expect(testButton).toBeDisabled();
    expect(testButton).toHaveTextContent('测试中…');
    expect(testButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('setup-save')).toBeDisabled();
    fireEvent.click(testButton);
    expect(apiMocks.testProvider).toHaveBeenCalledTimes(1);
    expect(apiMocks.testProvider).toHaveBeenCalledWith('anthropic', {});

    await act(async () => {
      testRequest.resolve({
        ok: true,
        provider: 'anthropic',
        model: 'claude-sonnet-test',
        text: 'OK from model'
      });
    });

    const status = await screen.findByTestId('setup-status-message');
    expect(status).toHaveTextContent('连接成功：claude-sonnet-test · 返回：OK from model');
    expect(apiKey).toHaveValue('');
    expect(testButton).toBeEnabled();
    expect(testButton).toHaveTextContent('测试连接');
  });

  it('测试连接失败显示 Provider 中文错误、保留输入并可重试成功', async () => {
    apiMocks.testProvider
      .mockRejectedValueOnce({
        status: 502,
        code: 'provider_call_failed',
        message: 'HTTP 502 upstream'
      })
      .mockResolvedValueOnce({
        ok: true,
        provider: 'anthropic',
        model: 'claude-sonnet-test',
        text: 'OK'
      });

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const apiKey = screen.getByTestId('setup-api-key');
    fireEvent.change(apiKey, { target: { value: SECRET_INPUT } });
    fireEvent.click(screen.getByTestId('setup-test'));

    const error = await screen.findByTestId('setup-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Provider 连接失败，请检查 API Key、模型和 Base URL 后重试');
    expect(apiKey).toHaveValue(SECRET_INPUT);
    expect(screen.getByTestId('setup-test')).toBeEnabled();

    fireEvent.click(screen.getByTestId('setup-test'));
    const status = await screen.findByTestId('setup-status-message');
    expect(status).toHaveTextContent('连接成功：claude-sonnet-test · 返回：OK');
    expect(screen.queryByTestId('setup-error')).not.toBeInTheDocument();
    expect(apiKey).toHaveValue('');
  });

  it('清空密钥需确认文案，提交 clearKey 且不携带空 apiKey', async () => {
    const clearedProvider: ProviderInfo = {
      ...baseProviders[0],
      configured: false,
      keySource: '',
      apiKey: ''
    };
    apiMocks.listProviders
      .mockResolvedValueOnce({ providers: baseProviders })
      .mockResolvedValueOnce({
        providers: [clearedProvider, ...baseProviders.slice(1)]
      });
    apiMocks.configureProvider.mockResolvedValue({
      ok: true,
      provider: clearedProvider
    });

    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const clearCheckbox = screen.getByTestId('setup-clear-key');
    fireEvent.click(clearCheckbox);
    expect(clearCheckbox).toBeChecked();
    expect(screen.getByTestId('setup-api-key')).toBeDisabled();
    expect(document.body).toHaveTextContent('确认清空');
    expect(document.body).toHaveTextContent('点击「保存并测试」后将删除本机已保存的 API Key');

    fireEvent.click(screen.getByTestId('setup-save'));

    await waitFor(() =>
      expect(apiMocks.configureProvider).toHaveBeenCalledWith('anthropic', {
        clearKey: true
      })
    );
    const payload = apiMocks.configureProvider.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('apiKey');
    await screen.findByTestId('setup-status-message');
    expect(clearCheckbox).not.toBeChecked();
    expect(screen.getByTestId('setup-api-key')).toBeEnabled();
    expect(
      within(screen.getByTestId('setup-provider-anthropic')).getByText('未配置')
    ).toBeInTheDocument();
  });

  it('非法 Base URL 在提交前显示中文校验错误并保留输入', async () => {
    render(<MainSessionSetupPanel open onClose={vi.fn()} />);
    await screen.findByTestId('setup-provider-form');

    const baseUrl = screen.getByTestId('setup-base-url');
    fireEvent.change(baseUrl, { target: { value: 'ftp://example.com/v1' } });
    fireEvent.click(screen.getByTestId('setup-save'));

    const error = await screen.findByTestId('setup-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Base URL 仅支持 http:// 或 https://');
    expect(baseUrl).toHaveValue('ftp://example.com/v1');
    expect(apiMocks.configureProvider).not.toHaveBeenCalled();

    fireEvent.change(baseUrl, { target: { value: 'https://api.example.test/v1' } });
    fireEvent.click(screen.getByTestId('setup-save'));
    await screen.findByTestId('setup-status-message');
    expect(apiMocks.configureProvider).toHaveBeenCalledWith('anthropic', {
      baseUrl: 'https://api.example.test/v1'
    });
  });

  it('关闭按钮与 Escape 均调用 onClose', async () => {
    const onClose = vi.fn();
    render(<MainSessionSetupPanel open onClose={onClose} />);
    await screen.findByTestId('setup-provider-form');

    fireEvent.click(screen.getByTestId('setup-close'));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
