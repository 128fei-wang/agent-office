import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { ProviderInfo } from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  buildConfigurePayload,
  formatAgentStatus,
  formatProviderStatus,
  formatSetupError,
  formatTestResult,
  listCodeProviders,
  listSetupAgents,
  maskKey,
  pickProvider,
  providerStatusTone,
  validateBaseUrl,
  type SetupAgentView,
  type SetupProviderView
} from './setupUtils';
import './setupPanel.css';

type ProviderAction = '' | 'save' | 'test';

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
  const error = new Error(
    typeof response.error === 'string' ? response.error : 'request failed'
  ) as Error & { status: number; code: string };
  error.status = 400;
  error.code = typeof response.code === 'string' ? response.code : '';
  throw error;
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

  const mountedRef = useRef(true);
  const agentsRequestRef = useRef(0);
  const agentsInFlightRef = useRef(false);
  const providersRequestRef = useRef(0);
  const providerActionRef = useRef<ProviderAction>('');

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

  const selectedProvider = useMemo(
    () => providers.find((provider) => provider.id === selectedProviderId) || null,
    [providers, selectedProviderId]
  );
  const hasUnavailableAgent = useMemo(() => agents.some((agent) => !agent.available), [agents]);
  const providerBusy = providerAction !== '';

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
  }, [selectedProviderId]);

  function selectProvider(providerId: string) {
    if (providerBusy || providerId === selectedProviderId) return;
    setSelectedProviderId(providerId);
  }

  function handleLoadAgents() {
    if (agentsInFlightRef.current) return;
    void loadAgents(true);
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
    const validation = validateAndBuildPayload(selectedProvider);
    if (validation.error) {
      setProviderError(validation.error);
      setProviderStatus('');
      return;
    }

    const providerId = selectedProvider.id;
    providerActionRef.current = 'save';
    setProviderAction('save');
    setProviderError('');
    setProviderStatus('');
    try {
      const response = await api.configureProvider(providerId, validation.payload || {});
      throwIfResponseFailed(response);
      if (!mountedRef.current) return;

      setApiKey('');
      setClearKey(false);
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
      setProviderError(formatSetupError(err, '保存配置失败，请检查输入后重试'));
    } finally {
      providerActionRef.current = '';
      if (mountedRef.current) setProviderAction('');
    }
  }

  async function handleTestConnection() {
    if (!selectedProvider || providerActionRef.current) return;
    const providerId = selectedProvider.id;
    providerActionRef.current = 'test';
    setProviderAction('test');
    setProviderError('');
    setProviderStatus('');
    try {
      const response = await api.testProvider(providerId, {});
      throwIfResponseFailed(response);
      if (!mountedRef.current) return;
      setApiKey('');
      setProviderStatus(formatTestResult(response, providerId));
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setProviderError(formatSetupError(err, '测试连接失败，请检查 Provider 配置后重试'));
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
                {agents.map((agent) => (
                  <article
                    key={agent.id}
                    className={`ao-setup-agent-card${agent.available ? '' : ' is-unavailable'}`}
                    data-testid={`setup-agent-${agent.id}`}
                  >
                    <div className="ao-setup-agent-card__top">
                      <strong>{agent.name}</strong>
                      <span
                        className="ao-setup-badge"
                        data-tone={agent.available ? 'success' : agent.found ? 'danger' : 'muted'}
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
                  </article>
                ))}
              </div>
            ) : null}

            {agentsLoaded && hasUnavailableAgent ? (
              <p className="ao-setup-guidance">
                请安装官方 Claude Code 或 Codex CLI
                并完成登录，然后点击「刷新检测」。本面板不会执行安装或登录命令。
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
                        if (providerError) setProviderError('');
                        if (providerStatus) setProviderStatus('');
                      }}
                    />
                  </label>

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

                  <div className="ao-setup-actions">
                    <button
                      type="submit"
                      className="ao-setup-button is-primary"
                      data-testid="setup-save"
                      disabled={providerBusy}
                      aria-busy={providerAction === 'save' || undefined}
                    >
                      {providerAction === 'save' ? '保存中…' : '保存并测试'}
                    </button>
                    <button
                      type="button"
                      className="ao-setup-button"
                      data-testid="setup-test"
                      disabled={providerBusy}
                      aria-busy={providerAction === 'test' || undefined}
                      onClick={() => void handleTestConnection()}
                    >
                      {providerAction === 'test' ? '测试中…' : '测试连接'}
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
