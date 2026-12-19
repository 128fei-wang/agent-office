import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { ConfigureProviderInput, ProviderInfo } from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  agentStatusTone,
  buildConfigurePayload,
  buildProviderTestPayload,
  extractBaseUrlChange,
  formatAgentStatus,
  formatProviderStatus,
  formatSetupError,
  formatTestResult,
  getBaseUrlHostChange,
  hasProviderDraft,
  isBaseUrlChangeConfirmationError,
  listCodeProviders,
  listSetupAgents,
  maskKey,
  pickProvider,
  providerStatusTone,
  validateBaseUrl,
  type BaseUrlHostChange,
  type SetupAgentView,
  type SetupProviderView
} from './setupUtils';
import './setupPanel.css';

type ProviderAction = '' | 'save' | 'test';
type CopyStatus = 'idle' | 'copying' | 'copied' | 'failed';

interface CopyFeedback {
  key: string;
  status: CopyStatus;
}

export interface MainSessionSetupPanelProps {
  open: boolean;
  onClose: () => void;
  onProviderChanged?: (providerId: string, provider?: ProviderInfo) => void;
}

interface MainSessionSetupPanelContentProps {
  onClose: () => void;
  onProviderChanged?: (providerId: string, provider?: ProviderInfo) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function throwIfResponseFailed(response: unknown): void {
  if (!isRecord(response) || response.ok !== false) return;
  const message =
    typeof response.error === 'string'
      ? response.error
      : typeof response.message === 'string'
        ? response.message
        : 'request failed';
  const error = new Error(message) as Error & {
    status: number;
    code: string;
    details: unknown;
    [key: string]: unknown;
  };
  error.status = 400;
  error.code = typeof response.code === 'string' ? response.code : '';
  error.details = response;
  for (const key of ['oldHost', 'newHost', 'old_host', 'new_host', 'fromHost', 'toHost']) {
    if (typeof response[key] === 'string') error[key] = response[key];
  }
  throw error;
}

async function writeClipboardText(text: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    throw new Error('clipboard_unavailable');
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.className = 'ao-setup-clipboard-proxy';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('copy_failed');
}

interface SetupCommandBlockProps {
  testId: string;
  copyTestId: string;
  label: string;
  command: string;
  status: CopyStatus;
  copyBlocked: boolean;
  onCopy: () => void;
}

function SetupCommandBlock({
  testId,
  copyTestId,
  label,
  command,
  status,
  copyBlocked,
  onCopy
}: SetupCommandBlockProps) {
  const copying = status === 'copying';
  const buttonLabel =
    status === 'copying'
      ? '复制中…'
      : status === 'copied'
        ? '已复制'
        : status === 'failed'
          ? '复制失败，重试'
          : '复制命令';
  return (
    <div className="ao-setup-command" data-testid={testId}>
      <div className="ao-setup-command__head">
        <span className="ao-setup-command__label">{label}</span>
        <button
          type="button"
          className="ao-setup-button ao-setup-copy-button"
          data-testid={copyTestId}
          disabled={copying || copyBlocked}
          aria-busy={copying || undefined}
          aria-live="polite"
          onClick={onCopy}
        >
          {buttonLabel}
        </button>
      </div>
      <code>{command}</code>
    </div>
  );
}

function MainSessionSetupPanelContent({
  onClose,
  onProviderChanged
}: MainSessionSetupPanelContentProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const agentsHeadingId = `${baseId}-agents-heading`;
  const providersHeadingId = `${baseId}-providers-heading`;
  const apiKeyId = `${baseId}-api-key`;
  const baseUrlId = `${baseId}-base-url`;
  const modelId = `${baseId}-model`;
  const apiKeyHintId = `${baseId}-api-key-hint`;
  const providerDraftHintId = `${baseId}-provider-draft-hint`;
  const confirmTitleId = `${baseId}-base-url-change-title`;
  const confirmReasonId = `${baseId}-base-url-change-reason`;

  const mountedRef = useRef(true);
  const agentsRequestRef = useRef(0);
  const agentsInFlightRef = useRef(false);
  const providersRequestRef = useRef(0);
  const providerActionRef = useRef<ProviderAction>('');
  const copyInFlightRef = useRef('');

  const [agents, setAgents] = useState<SetupAgentView[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [agentsBusy, setAgentsBusy] = useState(true);
  const [agentsError, setAgentsError] = useState('');

  const [providers, setProviders] = useState<SetupProviderView[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providersError, setProvidersError] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState('');

  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [providerAction, setProviderAction] = useState<ProviderAction>('');
  const [providerError, setProviderError] = useState('');
  const [providerStatus, setProviderStatus] = useState('');
  const [baseUrlConfirmed, setBaseUrlConfirmed] = useState(false);
  const [serverBaseUrlChange, setServerBaseUrlChange] = useState<BaseUrlHostChange | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>({ key: '', status: 'idle' });

  const selectedProvider = useMemo(
    () => providers.find((provider) => provider.id === selectedProviderId) || null,
    [providers, selectedProviderId]
  );
  const hasUnavailableAgent = useMemo(
    () => agents.some((agent) => agent.state !== 'ready'),
    [agents]
  );
  const providerBusy = providerAction !== '';
  const hostChange = selectedProvider ? getBaseUrlHostChange(selectedProvider, baseUrl) : null;
  const baseUrlChange = hostChange || serverBaseUrlChange;
  const confirmationBlocked = Boolean(baseUrlChange) && !baseUrlConfirmed;
  const hasDraft = hasProviderDraft(
    {
      apiKey,
      baseUrl,
      model,
      clearKey
    },
    selectedProvider
  );

  const loadAgents = useCallback(async (refresh: boolean) => {
    if (agentsInFlightRef.current) return;
    agentsInFlightRef.current = true;
    const requestId = agentsRequestRef.current + 1;
    agentsRequestRef.current = requestId;
    setAgentsBusy(true);
    setAgentsError('');
    try {
      const response = await api.listAgentSessionAgents(refresh);
      if (!mountedRef.current || agentsRequestRef.current !== requestId) return;
      const normalized = listSetupAgents(response?.agents);
      setAgents(normalized);
      setAgentsLoaded(true);
      setCopyFeedback({ key: '', status: 'idle' });
    } catch (err: unknown) {
      if (!mountedRef.current || agentsRequestRef.current !== requestId) return;
      setAgentsError(
        formatSetupError(
          err,
          refresh ? '刷新 Agent 状态失败，请重试' : '加载本机 Agent 失败，请重试'
        )
      );
    } finally {
      agentsInFlightRef.current = false;
      if (mountedRef.current && agentsRequestRef.current === requestId) {
        setAgentsBusy(false);
      }
    }
  }, []);

  const loadProviders = useCallback(async () => {
    const requestId = providersRequestRef.current + 1;
    providersRequestRef.current = requestId;
    setProvidersLoading(true);
    setProvidersError('');
    try {
      const response = await api.listProviders();
      const normalized = listCodeProviders(response?.providers);
      if (!mountedRef.current || providersRequestRef.current !== requestId) return [];
      setProviders(normalized);
      setSelectedProviderId((previous) => {
        if (previous && normalized.some((provider) => provider.id === previous)) return previous;
        return pickProvider(normalized)?.id || '';
      });
      return normalized;
    } catch (err: unknown) {
      if (!mountedRef.current || providersRequestRef.current !== requestId) return [];
      setProvidersError(formatSetupError(err, '加载 Provider 列表失败，请重试'));
      return [];
    } finally {
      if (mountedRef.current && providersRequestRef.current === requestId) {
        setProvidersLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      agentsRequestRef.current += 1;
      providersRequestRef.current += 1;
      agentsInFlightRef.current = false;
      providerActionRef.current = '';
      copyInFlightRef.current = '';
    };
  }, []);

  useEffect(() => {
    void loadAgents(true);
    void loadProviders();
  }, [loadAgents, loadProviders]);

  useEffect(() => {
    setApiKey('');
    setBaseUrl('');
    setModel('');
    setClearKey(false);
    setProviderError('');
    setProviderStatus('');
    setBaseUrlConfirmed(false);
    setServerBaseUrlChange(null);
  }, [selectedProviderId]);

  function selectProvider(providerId: string) {
    if (providerBusy || providerId === selectedProviderId) return;
    setApiKey('');
    setBaseUrl('');
    setModel('');
    setClearKey(false);
    setProviderError('');
    setProviderStatus('');
    setBaseUrlConfirmed(false);
    setServerBaseUrlChange(null);
    setSelectedProviderId(providerId);
  }

  function handleLoadAgents() {
    if (agentsInFlightRef.current) return;
    void loadAgents(true);
  }

  async function handleCopyCommand(agentId: string, kind: 'login' | 'install', command: string) {
    const key = `${agentId}:${kind}`;
    if (!command || copyInFlightRef.current) return;
    copyInFlightRef.current = key;
    setCopyFeedback({ key, status: 'copying' });
    try {
      await writeClipboardText(command);
      if (!mountedRef.current) return;
      setCopyFeedback({ key, status: 'copied' });
    } catch {
      if (!mountedRef.current) return;
      setCopyFeedback({ key, status: 'failed' });
    } finally {
      if (copyInFlightRef.current === key) copyInFlightRef.current = '';
    }
  }

  function recordProviderError(
    err: unknown,
    fallback: string,
    provider: SetupProviderView,
    draftBaseUrl: string
  ) {
    if (isBaseUrlChangeConfirmationError(err)) {
      setServerBaseUrlChange(
        extractBaseUrlChange(err, provider, draftBaseUrl) || {
          oldHost: '现有主机',
          newHost: '新主机'
        }
      );
      setBaseUrlConfirmed(false);
    }
    setProviderError(formatSetupError(err, fallback));
  }

  function validateAndBuildPayload(provider: SetupProviderView) {
    if (
      !clearKey &&
      !provider.keyOptional &&
      !provider.configured &&
      !provider.detected &&
      !apiKey.trim()
    ) {
      return { error: '请输入 API Key；也可以先完成环境变量配置后点击刷新。' };
    }
    const baseUrlError = validateBaseUrl(baseUrl);
    if (baseUrlError) return { error: baseUrlError };
    return {
      payload: buildConfigurePayload({
        apiKey,
        baseUrl,
        model,
        clearKey
      })
    };
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProvider || providerActionRef.current) return;
    if (confirmationBlocked) {
      setProviderError(
        baseUrlChange
          ? `请先确认将现有密钥发送到 ${baseUrlChange.newHost} 后再保存或测试。`
          : '请先确认 Base URL 变更后再保存或测试。'
      );
      setProviderStatus('');
      return;
    }
    const validation = validateAndBuildPayload(selectedProvider);
    if (validation.error) {
      setProviderError(validation.error);
      setProviderStatus('');
      return;
    }

    const providerId = selectedProvider.id;
    const payload: ConfigureProviderInput = { ...(validation.payload || {}) };
    if (baseUrlChange && baseUrlConfirmed) payload.confirmBaseUrlChange = true;
    providerActionRef.current = 'save';
    setProviderAction('save');
    setProviderError('');
    setProviderStatus('');
    try {
      const response = await api.configureProvider(providerId, payload);
      throwIfResponseFailed(response);
      if (!mountedRef.current) return;

      setApiKey('');
      setClearKey(false);
      setServerBaseUrlChange(null);
      let refreshed: SetupProviderView[] = [];
      let refreshFailed = false;
      try {
        const listResponse = await api.listProviders();
        refreshed = listCodeProviders(listResponse?.providers);
      } catch {
        refreshFailed = true;
        refreshed = [];
      }
      if (!mountedRef.current) return;

      let nextProviders = refreshed;
      const savedRaw = response?.provider;
      if (savedRaw && !nextProviders.some((provider) => provider.id === providerId)) {
        nextProviders = listCodeProviders([
          ...nextProviders.map((provider) => provider.raw),
          savedRaw
        ]);
      }
      if (!nextProviders.some((provider) => provider.id === providerId)) {
        nextProviders = listCodeProviders([
          ...nextProviders.map((provider) => provider.raw),
          selectedProvider.raw
        ]);
      }
      if (nextProviders.length > 0) {
        setProviders(nextProviders);
        setSelectedProviderId((previous) =>
          nextProviders.some((provider) => provider.id === previous) ? previous : providerId
        );
      }
      const savedProvider =
        nextProviders.find((provider) => provider.id === providerId)?.raw || selectedProvider.raw;
      onProviderChanged?.(providerId, savedProvider);
      setProviderStatus(
        refreshFailed
          ? '配置已保存并测试成功；Provider 列表刷新失败，可稍后重试。'
          : '配置已保存并测试成功'
      );
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      recordProviderError(err, '保存配置失败，请检查输入后重试', selectedProvider, baseUrl);
    } finally {
      providerActionRef.current = '';
      if (mountedRef.current) setProviderAction('');
    }
  }

  async function handleTestConnection() {
    if (!selectedProvider || providerActionRef.current) return;
    if (confirmationBlocked) {
      setProviderError(
        baseUrlChange
          ? `请先确认将现有密钥发送到 ${baseUrlChange.newHost} 后再保存或测试。`
          : '请先确认 Base URL 变更后再保存或测试。'
      );
      setProviderStatus('');
      return;
    }
    const baseUrlError = validateBaseUrl(baseUrl);
    if (baseUrlError) {
      setProviderError(baseUrlError);
      setProviderStatus('');
      return;
    }
    const providerId = selectedProvider.id;
    const candidate = buildProviderTestPayload(
      {
        apiKey,
        baseUrl,
        model
      },
      Boolean(baseUrlChange && baseUrlConfirmed)
    );
    providerActionRef.current = 'test';
    setProviderAction('test');
    setProviderError('');
    setProviderStatus('');
    try {
      const response = await api.testProvider(providerId, candidate);
      throwIfResponseFailed(response);
      if (!mountedRef.current) return;
      setProviderStatus(formatTestResult(response, providerId, hasDraft));
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      recordProviderError(
        err,
        '测试连接失败，请检查 Provider 配置后重试',
        selectedProvider,
        baseUrl
      );
    } finally {
      providerActionRef.current = '';
      if (mountedRef.current) setProviderAction('');
    }
  }

  const selectedStatus = selectedProvider ? formatProviderStatus(selectedProvider) : '';
  const selectedMaskedKey = selectedProvider ? maskKey(selectedProvider) : '';
  const apiKeyPlaceholder = !selectedProvider
    ? ''
    : selectedProvider.keySource === 'file'
      ? '留空保持现有密钥'
      : selectedProvider.detected
        ? '已检测环境变量，留空沿用'
        : selectedProvider.configured
          ? '留空保持现有密钥'
          : selectedProvider.keyOptional
            ? '无需填写 API Key'
            : '请输入 API Key';
  const baseUrlPlaceholder = selectedProvider?.baseUrl || 'https://api.example.com/v1';
  const modelPlaceholder = selectedProvider?.model || '使用 Provider 默认模型';
  const draftHint = clearKey
    ? '清空密钥操作尚未保存；草稿测试不会清空现有密钥。'
    : hasDraft
      ? '未保存草稿：仅测试当前输入，不写入配置。'
      : '草稿测试使用当前配置，不写入文件。';
  const testDraftLabel = hasDraft ? '测试当前输入（未保存）' : '测试草稿连接';

  return (
    <Modal
      open
      onClose={onClose}
      label="主会话设置"
      dialogClassName="ao-modal--lg"
      testId="main-session-setup-modal"
    >
      <div className="ao-setup-panel">
        <header className="ao-setup-header">
          <div className="ao-setup-header__copy">
            <h2 id={titleId}>主会话设置</h2>
            <p>检查本机代码 Agent 就绪状态，并配置主会话使用的 Provider 与 API Key。</p>
          </div>
          <button
            type="button"
            className="ao-setup-close"
            aria-label="关闭主会话设置"
            title="关闭主会话设置"
            data-testid="setup-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-setup-body">
          <section
            className="ao-setup-section"
            aria-labelledby={agentsHeadingId}
            data-testid="setup-agents-section"
          >
            <div className="ao-setup-section-head">
              <div className="ao-setup-section-title">
                <h3 id={agentsHeadingId}>Agent 就绪</h3>
                <p>主会话可直接使用本机已安装并登录的 Claude Code 或 Codex CLI。</p>
              </div>
              <button
                type="button"
                className="ao-setup-button"
                data-testid="setup-refresh-agents"
                disabled={agentsBusy}
                aria-busy={agentsBusy || undefined}
                onClick={handleLoadAgents}
              >
                {agentsBusy ? '检测中…' : '刷新检测'}
              </button>
            </div>

            {agentsError ? (
              <div
                className="ao-setup-feedback is-error"
                role="alert"
                data-testid="setup-agent-error"
              >
                <span>{agentsError}</span>
                <button
                  type="button"
                  className="ao-setup-link-button"
                  disabled={agentsBusy}
                  onClick={handleLoadAgents}
                >
                  重试
                </button>
              </div>
            ) : null}

            {agentsBusy && !agentsLoaded ? (
              <p className="ao-setup-state" role="status" aria-busy="true">
                正在检测本机 Agent…
              </p>
            ) : null}

            {agentsLoaded ? (
              <div className="ao-setup-agent-list">
                {agents.map((agent) => {
                  const copyBusy = copyFeedback.status === 'copying';
                  const loginKey = `${agent.id}:login`;
                  const installKey = `${agent.id}:install`;
                  const loginStatus = copyFeedback.key === loginKey ? copyFeedback.status : 'idle';
                  const installStatus =
                    copyFeedback.key === installKey ? copyFeedback.status : 'idle';
                  return (
                    <article
                      key={agent.id}
                      className={`ao-setup-agent-card${agent.state === 'ready' ? '' : ' is-unavailable'}`}
                      data-testid={`setup-agent-${agent.id}`}
                      data-agent-state={agent.state}
                    >
                      <div className="ao-setup-agent-card__top">
                        <strong>{agent.name}</strong>
                        <span
                          className="ao-setup-badge"
                          data-tone={agentStatusTone(agent)}
                          data-testid={`setup-agent-state-${agent.id}`}
                        >
                          {formatAgentStatus(agent)}
                        </span>
                      </div>
                      <dl className="ao-setup-agent-meta">
                        <dt>版本</dt>
                        <dd>{agent.version}</dd>
                        <dt>路径</dt>
                        <dd className="ao-setup-agent-path">{agent.path}</dd>
                      </dl>
                      <p className="ao-setup-agent-reason">{agent.reason}</p>
                      {agent.state === 'needs_login' && agent.loginCommand ? (
                        <SetupCommandBlock
                          testId={`setup-agent-login-command-${agent.id}`}
                          copyTestId={`setup-copy-login-command-${agent.id}`}
                          label="登录命令"
                          command={agent.loginCommand}
                          status={loginStatus}
                          copyBlocked={copyBusy}
                          onCopy={() =>
                            void handleCopyCommand(agent.id, 'login', agent.loginCommand)
                          }
                        />
                      ) : null}
                      {agent.state === 'not_installed' && agent.installCommand ? (
                        <SetupCommandBlock
                          testId={`setup-agent-install-command-${agent.id}`}
                          copyTestId={`setup-copy-install-command-${agent.id}`}
                          label="安装命令"
                          command={agent.installCommand}
                          status={installStatus}
                          copyBlocked={copyBusy}
                          onCopy={() =>
                            void handleCopyCommand(agent.id, 'install', agent.installCommand)
                          }
                        />
                      ) : null}
                    </article>
                  );
                })}
              </div>
            ) : null}

            {agentsLoaded && hasUnavailableAgent ? (
              <p className="ao-setup-guidance">
                需要安装或登录时，可复制卡片中的命令到终端执行；完成后点击「刷新检测」。本面板不会自动执行安装或登录命令。
              </p>
            ) : null}
          </section>

          <section className="ao-setup-section" aria-labelledby={providersHeadingId}>
            <div className="ao-setup-section-head">
              <div className="ao-setup-section-title">
                <h3 id={providersHeadingId}>Provider 与 API Key</h3>
                <p>Claude 与 OpenAI 优先用于代码 Agent；其他 Provider 可按需配置。</p>
              </div>
            </div>

            <div className="ao-setup-provider-layout">
              <div className="ao-setup-provider-list" aria-label="Provider 列表">
                {providersLoading ? (
                  <p className="ao-setup-state" role="status" aria-busy="true">
                    正在加载 Provider…
                  </p>
                ) : null}

                {!providersLoading && providersError ? (
                  <div
                    className="ao-setup-feedback is-error"
                    role="alert"
                    data-testid="setup-provider-list-error"
                  >
                    <span>{providersError}</span>
                    <button
                      type="button"
                      className="ao-setup-link-button"
                      data-testid="setup-provider-retry"
                      onClick={() => void loadProviders()}
                    >
                      重试
                    </button>
                  </div>
                ) : null}

                {!providersLoading && !providersError && providers.length === 0 ? (
                  <div className="ao-setup-empty" data-testid="setup-provider-empty">
                    <p>暂未发现可用 Provider。请检查本机配置后重试。</p>
                    <button
                      type="button"
                      className="ao-setup-button"
                      data-testid="setup-provider-retry"
                      onClick={() => void loadProviders()}
                    >
                      重试
                    </button>
                  </div>
                ) : null}

                {!providersLoading && !providersError
                  ? providers.map((provider) => {
                      const selected = provider.id === selectedProviderId;
                      return (
                        <button
                          key={provider.id}
                          type="button"
                          className={`ao-setup-provider-card${selected ? ' is-selected' : ''}`}
                          aria-pressed={selected}
                          disabled={providerBusy}
                          data-testid={`setup-provider-${provider.id}`}
                          onClick={() => selectProvider(provider.id)}
                        >
                          <span className="ao-setup-provider-card__top">
                            <strong>{provider.name}</strong>
                            <span
                              className="ao-setup-badge"
                              data-tone={provider.optional ? 'muted' : 'accent'}
                            >
                              {provider.optional ? '可选' : '推荐'}
                            </span>
                          </span>
                          <span className="ao-setup-provider-card__status">
                            <span
                              className="ao-setup-badge"
                              data-tone={providerStatusTone(provider)}
                            >
                              {formatProviderStatus(provider)}
                            </span>
                          </span>
                          <span className="ao-setup-provider-card__meta">
                            <span>当前模型</span>
                            <code>{provider.model || '使用默认模型'}</code>
                          </span>
                          <span className="ao-setup-provider-card__meta">
                            <span>Base URL</span>
                            <code>{provider.baseUrl || '使用默认地址'}</code>
                          </span>
                          <span className="ao-setup-provider-card__key">
                            API Key：{maskKey(provider)}
                          </span>
                          {provider.note ? (
                            <span className="ao-setup-provider-card__note">{provider.note}</span>
                          ) : null}
                        </button>
                      );
                    })
                  : null}
              </div>

              {selectedProvider ? (
                <form
                  className="ao-setup-form"
                  data-testid="setup-provider-form"
                  noValidate
                  onSubmit={(event) => void handleSave(event)}
                >
                  <div className="ao-setup-form__head">
                    <div>
                      <h4>{selectedProvider.name}</h4>
                      <p>
                        当前状态：{selectedStatus} · {selectedMaskedKey}
                      </p>
                    </div>
                  </div>

                  <label className="ao-setup-field" htmlFor={apiKeyId}>
                    <span className="ao-setup-field__label">
                      <span>API Key</span>
                      <span className="ao-setup-field__hint">
                        {selectedProvider.keyOptional
                          ? '此 Provider 不需要密钥'
                          : '不回显已保存密钥'}
                      </span>
                    </span>
                    <input
                      id={apiKeyId}
                      type="password"
                      data-testid="setup-api-key"
                      value={apiKey}
                      disabled={providerBusy || clearKey}
                      autoComplete="new-password"
                      spellCheck={false}
                      aria-describedby={apiKeyHintId}
                      placeholder={apiKeyPlaceholder}
                      onChange={(event) => {
                        setApiKey(event.target.value);
                        if (providerError) setProviderError('');
                        if (providerStatus) setProviderStatus('');
                      }}
                    />
                  </label>

                  <label className="ao-setup-checkbox">
                    <input
                      type="checkbox"
                      data-testid="setup-clear-key"
                      checked={clearKey}
                      disabled={providerBusy}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setClearKey(checked);
                        if (checked) setApiKey('');
                        if (providerError) setProviderError('');
                        if (providerStatus) setProviderStatus('');
                      }}
                    />
                    <span>清空已保存的 API Key</span>
                  </label>
                  <p id={apiKeyHintId} className="ao-setup-field-note">
                    密钥仅在本机保存，界面始终以掩码显示。
                  </p>

                  {clearKey ? (
                    <p className="ao-setup-confirm" role="note">
                      <strong>确认清空：</strong>
                      点击「保存并测试」后将删除本机已保存的 API
                      Key；若未检测到环境变量，保存并测试会失败。
                    </p>
                  ) : null}

                  <label className="ao-setup-field" htmlFor={baseUrlId}>
                    <span className="ao-setup-field__label">
                      <span>Base URL</span>
                      <span className="ao-setup-field__hint">可选</span>
                    </span>
                    <input
                      id={baseUrlId}
                      type="text"
                      data-testid="setup-base-url"
                      value={baseUrl}
                      disabled={providerBusy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={baseUrlPlaceholder}
                      onChange={(event) => {
                        setBaseUrl(event.target.value);
                        setBaseUrlConfirmed(false);
                        setServerBaseUrlChange(null);
                        if (providerError) setProviderError('');
                        if (providerStatus) setProviderStatus('');
                      }}
                    />
                  </label>

                  {baseUrlChange ? (
                    <div
                      className="ao-setup-base-url-change"
                      data-testid="setup-base-url-change"
                      role="group"
                      aria-labelledby={confirmTitleId}
                    >
                      <strong id={confirmTitleId}>确认 Base URL 变更</strong>
                      <p className="ao-setup-base-url-change__hosts">
                        <code>{baseUrlChange.oldHost}</code>
                        <span aria-hidden="true"> → </span>
                        <code>{baseUrlChange.newHost}</code>
                      </p>
                      <p className="ao-setup-base-url-change__copy">现有密钥将发送到新主机。</p>
                      <label className="ao-setup-checkbox">
                        <input
                          type="checkbox"
                          data-testid="setup-confirm-base-url"
                          checked={baseUrlConfirmed}
                          disabled={providerBusy}
                          aria-describedby={confirmReasonId}
                          onChange={(event) => {
                            setBaseUrlConfirmed(event.target.checked);
                            if (providerError) setProviderError('');
                            if (providerStatus) setProviderStatus('');
                          }}
                        />
                        <span>我确认将现有密钥发送到新主机</span>
                      </label>
                      <p
                        id={confirmReasonId}
                        className="ao-setup-base-url-change__reason"
                        data-testid="setup-confirm-base-url-reason"
                      >
                        {baseUrlConfirmed
                          ? '已确认；保存和测试请求会携带 confirmBaseUrlChange=true。'
                          : '请先勾选确认；未确认前不能保存或测试。'}
                      </p>
                    </div>
                  ) : null}

                  <label className="ao-setup-field" htmlFor={modelId}>
                    <span className="ao-setup-field__label">
                      <span>模型</span>
                      <span className="ao-setup-field__hint">可选</span>
                    </span>
                    <input
                      id={modelId}
                      type="text"
                      data-testid="setup-model"
                      value={model}
                      disabled={providerBusy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={modelPlaceholder}
                      onChange={(event) => {
                        setModel(event.target.value);
                        if (providerError) setProviderError('');
                        if (providerStatus) setProviderStatus('');
                      }}
                    />
                  </label>

                  {providerError ? (
                    <p
                      className="ao-setup-feedback is-error"
                      role="alert"
                      data-testid="setup-error"
                    >
                      {providerError}
                    </p>
                  ) : null}

                  {providerStatus ? (
                    <p
                      className="ao-setup-feedback is-success"
                      role="status"
                      aria-live="polite"
                      data-testid="setup-status-message"
                    >
                      {providerStatus}
                    </p>
                  ) : null}

                  <p
                    id={providerDraftHintId}
                    className="ao-setup-draft-hint"
                    data-testid="setup-provider-draft-hint"
                    data-draft={hasDraft ? 'true' : 'false'}
                  >
                    {draftHint}
                  </p>

                  <div className="ao-setup-actions">
                    <button
                      type="submit"
                      className="ao-setup-button is-primary"
                      data-testid="setup-save"
                      disabled={providerBusy || confirmationBlocked}
                      aria-busy={providerAction === 'save' || undefined}
                      aria-describedby={`${providerDraftHintId}${confirmationBlocked ? ` ${confirmReasonId}` : ''}`}
                    >
                      {providerAction === 'save' ? '保存中…' : '保存并测试'}
                    </button>
                    <button
                      type="button"
                      className="ao-setup-button"
                      data-testid="setup-test"
                      disabled={providerBusy || confirmationBlocked}
                      aria-busy={providerAction === 'test' || undefined}
                      aria-describedby={`${providerDraftHintId}${confirmationBlocked ? ` ${confirmReasonId}` : ''}`}
                      title={
                        hasDraft ? '使用当前尚未保存的输入测试连接' : '使用当前配置测试草稿连接'
                      }
                      onClick={() => void handleTestConnection()}
                    >
                      <span data-testid="setup-test-draft">
                        {providerAction === 'test' ? '测试中…' : testDraftLabel}
                      </span>
                    </button>
                  </div>
                </form>
              ) : null}
            </div>
          </section>
        </div>
      </div>
    </Modal>
  );
}

export function MainSessionSetupPanel(props: MainSessionSetupPanelProps): JSX.Element | null {
  if (!props.open) return null;
  return (
    <MainSessionSetupPanelContent
      onClose={props.onClose}
      onProviderChanged={props.onProviderChanged}
    />
  );
}
