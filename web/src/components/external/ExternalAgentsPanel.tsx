import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Modal } from '../modal/Modal';
import {
  agentNameById,
  agentStatusLabel,
  formatTaskTime,
  inviteStatusLabel,
  pendingAckTasks,
  sortTasksDesc,
  taskStatusLabel,
  tunnelDisplayUrl,
  tunnelProviderLabel,
  tunnelStatusLabel,
  validateTaskDraft,
  type ExternalA2AInfo,
  type ExternalAgentInfo,
  type ExternalAgentInvite,
  type ExternalAgentTask,
  type ExternalServerStatus,
  type ExternalTaskDraft,
  type ExternalTunnelStatus
} from './externalAgentsUtils';
import './externalAgents.css';

const COPY_RESET_DELAY_MS = 2000;

export interface ExternalAgentsPanelProps {
  open: boolean;
  status: ExternalServerStatus | null;
  agents: ExternalAgentInfo[];
  invites: ExternalAgentInvite[];
  tasks: ExternalAgentTask[];
  instruction: string;
  activeInvite: ExternalAgentInvite | null;
  loading?: boolean;
  error?: string;
  busy?: boolean;
  tunnel?: ExternalTunnelStatus | null;
  a2a?: ExternalA2AInfo | null;
  tunnelBusy?: boolean;
  tunnelError?: string;
  onStartTunnel?: () => void | Promise<void>;
  onStopTunnel?: () => void | Promise<void>;
  onClose: () => void;
  onRefresh: () => void;
  onGenerateInvite: (baseUrl?: string) => void | Promise<void>;
  onRevokeInvite: (id: string) => void | Promise<void>;
  onRemoveAgent: (id: string) => void | Promise<void>;
  onDispatchTask: (draft: ExternalTaskDraft) => void | Promise<void>;
  onAckTask: (id: string) => void | Promise<void>;
  copyText?: (text: string) => Promise<void> | void;
}

async function copyWithBrowserClipboard(text: string): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall through to the legacy copy path below.
  }
  try {
    if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  } catch {
    // Clipboard access is best-effort and must never throw into the panel.
  }
}

export function ExternalAgentsPanel({
  open,
  status,
  agents,
  invites,
  tasks,
  instruction,
  activeInvite,
  loading,
  error,
  busy,
  tunnel,
  a2a,
  tunnelBusy,
  tunnelError,
  onStartTunnel,
  onStopTunnel,
  onClose,
  onRefresh,
  onGenerateInvite,
  onRevokeInvite,
  onRemoveAgent,
  onDispatchTask,
  onAckTask,
  copyText
}: ExternalAgentsPanelProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const copyTimerRef = useRef<number | null>(null);
  const fieldCopyTimerRef = useRef<number | null>(null);

  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedField, setCopiedField] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const safeAgents = useMemo(() => (Array.isArray(agents) ? agents : []), [agents]);
  const safeInvites = useMemo(() => (Array.isArray(invites) ? invites : []), [invites]);
  const safeTasks = useMemo(() => (Array.isArray(tasks) ? tasks : []), [tasks]);

  useEffect(() => {
    setCopied(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [instruction]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (fieldCopyTimerRef.current !== null) {
        window.clearTimeout(fieldCopyTimerRef.current);
        fieldCopyTimerRef.current = null;
      }
    };
  }, []);

  const sortedTasks = useMemo(() => sortTasksDesc(safeTasks), [safeTasks]);
  const ackPendingIds = useMemo(
    () => new Set(pendingAckTasks(safeTasks).map((task) => task.id)),
    [safeTasks]
  );

  if (!open) return null;

  const selectedAgentValue = safeAgents.some((agent) => agent.id === selectedAgentId)
    ? selectedAgentId
    : (safeAgents[0]?.id ?? '');
  const validationError = validateTaskDraft({ agentId: selectedAgentValue, title, prompt });
  const errorText = typeof error === 'string' ? error.trim() : '';
  const showLoading = Boolean(loading) && safeAgents.length === 0 && safeInvites.length === 0;
  const serviceStopped = Boolean(status && !status.running);
  const activeInviteStatusText = activeInvite
    ? activeInvite.status === 'pending'
      ? '等待接入…'
      : inviteStatusLabel(activeInvite.status)
    : '';
  const activeInviteExpiresText = activeInvite ? formatTaskTime(activeInvite.expiresAt) : '';
  const actionLocked = Boolean(busy);
  const tunnelRunning = Boolean(tunnel?.running);
  const tunnelUrl = tunnelDisplayUrl(tunnel);
  const tunnelProviderText = tunnelProviderLabel(tunnel?.provider);
  const tunnelErrorText = typeof tunnelError === 'string' ? tunnelError.trim() : '';
  const showTunnelSection = Boolean(tunnel || onStartTunnel || onStopTunnel);
  const showA2A = Boolean(a2a?.enabled) && Boolean(tunnel || onStartTunnel);
  const a2aCardUrl = a2a ? String(a2a.cardUrl ?? '').trim() : '';
  const a2aEndpointUrl = a2a ? String(a2a.endpointUrl ?? '').trim() : '';
  const tunnelStatusText = tunnelBusy
    ? '开启中…'
    : tunnelRunning && tunnelUrl
      ? `公网入口：${tunnelStatusLabel(tunnel)} ${tunnelUrl}`
      : tunnelRunning
        ? `公网入口：${tunnelStatusLabel(tunnel)}`
        : '公网入口：未开启';

  async function runSafely(action: () => void | Promise<void>): Promise<void> {
    try {
      await action();
    } catch {
      // The parent surfaces failures through the `error` prop.
    }
  }

  function handleGenerateInvite(): void {
    if (actionLocked) return;
    const baseUrl = baseUrlInput.trim();
    void runSafely(() => onGenerateInvite(baseUrl || undefined));
  }

  async function handleCopyInstruction(): Promise<void> {
    if (!instruction) return;
    try {
      if (copyText) await copyText(instruction);
      else await copyWithBrowserClipboard(instruction);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, COPY_RESET_DELAY_MS);
    } catch {
      // Keep the button label unchanged when copying fails.
    }
  }

  async function handleCopyField(field: string, text: string): Promise<void> {
    if (!text) return;
    try {
      if (copyText) await copyText(text);
      else await copyWithBrowserClipboard(text);
      setCopiedField(field);
      if (fieldCopyTimerRef.current !== null) window.clearTimeout(fieldCopyTimerRef.current);
      fieldCopyTimerRef.current = window.setTimeout(() => {
        fieldCopyTimerRef.current = null;
        setCopiedField('');
      }, COPY_RESET_DELAY_MS);
    } catch {
      // Keep the button label unchanged when copying fails.
    }
  }

  async function handleDispatch(): Promise<void> {
    if (actionLocked || submitting) return;
    const draft: ExternalTaskDraft = {
      agentId: selectedAgentValue,
      title: title.trim(),
      prompt: prompt.trim()
    };
    if (validateTaskDraft(draft)) return;
    setSubmitting(true);
    try {
      await onDispatchTask(draft);
      setTitle('');
      setPrompt('');
    } catch {
      // Keep the draft so the user can retry.
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      dialogClassName="ao-external-dialog"
      overlayClassName="ao-external-overlay"
      testId="external-agents-modal"
      busy={Boolean(busy)}
    >
      <div className="ao-external-shell">
        <header className="ao-external-head">
          <div className="ao-external-heading">
            <h2 id={titleId}>添加外部 Agent</h2>
            <p id={descriptionId}>生成一段接入指令发给朋友的 Agent，接入后就能给它派任务。</p>
          </div>
          <button
            type="button"
            className="ao-external-close"
            aria-label="关闭外部 Agent 面板"
            title="关闭外部 Agent 面板"
            data-testid="external-agents-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-external-body">
          {showLoading ? (
            <div
              className="ao-external-loading"
              role="status"
              data-testid="external-agents-loading"
            >
              加载中…
            </div>
          ) : null}

          {errorText ? (
            <div className="ao-external-error" role="alert" data-testid="external-agents-error">
              <span>{errorText}</span>
              <button
                type="button"
                className="ao-external-button is-retry"
                data-testid="external-agents-retry"
                onClick={onRefresh}
              >
                重试
              </button>
            </div>
          ) : null}

          {serviceStopped ? (
            <p className="ao-external-notice" data-testid="external-agents-stopped">
              对外接入服务未启动（端口可能被占用，请检查 AO_EXTERNAL_AGENTS_PORT）
            </p>
          ) : null}

          <section className="ao-external-section" aria-labelledby={`${baseId}-invite-heading`}>
            <div className="ao-external-section-head">
              <h3 id={`${baseId}-invite-heading`}>接入指令</h3>
            </div>

            {showTunnelSection ? (
              <div className="ao-external-tunnel">
                <div className="ao-external-tunnel-head">
                  <h4 className="ao-external-subheading">公网入口</h4>
                  <span
                    className="ao-external-tunnel-status"
                    data-testid="external-tunnel-status"
                    role="status"
                  >
                    {tunnelStatusText}
                  </span>
                  {tunnelRunning && tunnelProviderText ? (
                    <span
                      className="ao-external-badge ao-external-tunnel-provider"
                      data-testid="external-tunnel-provider"
                      data-provider={tunnelProviderText}
                    >
                      {`来源：${tunnelProviderText}`}
                    </span>
                  ) : null}
                </div>

                <div className="ao-external-tunnel-actions">
                  {onStartTunnel ? (
                    <button
                      type="button"
                      className="ao-external-button is-primary"
                      data-testid="external-tunnel-start"
                      disabled={Boolean(tunnelBusy) || tunnelRunning}
                      onClick={() => void runSafely(() => onStartTunnel())}
                    >
                      开启公网入口
                    </button>
                  ) : null}
                  {tunnelRunning && onStopTunnel ? (
                    <button
                      type="button"
                      className="ao-external-button is-danger"
                      data-testid="external-tunnel-stop"
                      disabled={Boolean(tunnelBusy)}
                      onClick={() => void runSafely(() => onStopTunnel())}
                    >
                      关闭公网入口
                    </button>
                  ) : null}
                  {tunnelRunning && tunnelUrl ? (
                    <button
                      type="button"
                      className="ao-external-button"
                      data-testid="external-copy-tunnel-url"
                      onClick={() => void handleCopyField('tunnel', tunnelUrl)}
                    >
                      {copiedField === 'tunnel' ? '已复制' : '复制公网地址'}
                    </button>
                  ) : null}
                </div>

                {tunnelErrorText ? (
                  <p
                    className="ao-external-tunnel-error"
                    role="alert"
                    data-testid="external-tunnel-error"
                  >
                    {tunnelErrorText}
                  </p>
                ) : null}

                {tunnel && tunnel.available === false ? (
                  <p
                    className="ao-external-tunnel-hint"
                    data-testid="external-tunnel-available-hint"
                  >
                    未检测到 cloudflared，点击开启会自动下载（或设置 AGENT_OFFICE_CLOUDFLARED_BIN）
                  </p>
                ) : null}

                {tunnelRunning && tunnelUrl ? (
                  <div className="ao-external-tunnel-url-row">
                    <span className="ao-external-label">公网地址</span>
                    <code className="ao-external-url" data-testid="external-tunnel-url">
                      {tunnelUrl}
                    </code>
                  </div>
                ) : null}

                <p className="ao-external-tunnel-hint">
                  开启后接入指令自动使用公网地址，朋友无需同一网络；关闭即断开公网入口（管理接口仍仅本机可用）
                </p>
              </div>
            ) : null}

            <div className="ao-external-invite-form">
              <input
                type="text"
                className="ao-external-input"
                data-testid="external-base-url"
                aria-label="对外接入地址"
                placeholder="对外接入地址（可选，如 http://192.168.1.5:8790 或你的隧道地址）"
                value={baseUrlInput}
                onChange={(event) => setBaseUrlInput(event.target.value)}
              />
              <button
                type="button"
                className="ao-external-button is-primary"
                data-testid="external-generate-invite"
                disabled={actionLocked}
                onClick={handleGenerateInvite}
              >
                生成接入码
              </button>
            </div>

            {instruction ? (
              <div className="ao-external-instruction-box">
                <pre className="ao-external-pre" data-testid="external-agents-instruction">
                  {instruction}
                </pre>
                <div className="ao-external-instruction-actions">
                  <button
                    type="button"
                    className="ao-external-button"
                    data-testid="external-copy-instruction"
                    onClick={() => void handleCopyInstruction()}
                  >
                    {copied ? '已复制' : '复制指令'}
                  </button>
                </div>
              </div>
            ) : null}

            {activeInvite ? (
              <div className="ao-external-invite-status" data-testid="external-invite-status">
                <span
                  className={`ao-external-badge is-invite-${activeInvite.status}`}
                  data-testid="external-invite-status-badge"
                >
                  {activeInviteStatusText}
                </span>
                {activeInviteExpiresText ? (
                  <span className="ao-external-meta">有效期至 {activeInviteExpiresText}</span>
                ) : null}
                {activeInvite.status === 'pending' ? (
                  <button
                    type="button"
                    className="ao-external-button is-danger"
                    data-testid="external-revoke-invite"
                    disabled={actionLocked}
                    onClick={() => void runSafely(() => onRevokeInvite(activeInvite.id))}
                  >
                    撤销
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>

          {showA2A && a2a ? (
            <section className="ao-external-section" aria-labelledby={`${baseId}-a2a-heading`}>
              <div className="ao-external-section-head">
                <h3 id={`${baseId}-a2a-heading`}>A2A 兼容</h3>
              </div>
              <div className="ao-external-a2a" data-testid="external-a2a-info">
                <p className="ao-external-a2a-desc">
                  其他支持 A2A 的 Agent 可用此 Card 调用已接入的外部 Agent
                </p>
                {a2aCardUrl ? (
                  <div className="ao-external-a2a-row">
                    <span className="ao-external-label">Agent Card：</span>
                    <code className="ao-external-url">{a2aCardUrl}</code>
                    <button
                      type="button"
                      className="ao-external-button"
                      data-testid="external-copy-a2a-card"
                      onClick={() => void handleCopyField('a2a-card', a2aCardUrl)}
                    >
                      {copiedField === 'a2a-card' ? '已复制' : '复制 Card 地址'}
                    </button>
                  </div>
                ) : null}
                {a2aEndpointUrl ? (
                  <div className="ao-external-a2a-row">
                    <span className="ao-external-label">端点：</span>
                    <code className="ao-external-url">{a2aEndpointUrl}</code>
                    <button
                      type="button"
                      className="ao-external-button"
                      data-testid="external-copy-a2a-endpoint"
                      onClick={() => void handleCopyField('a2a-endpoint', a2aEndpointUrl)}
                    >
                      {copiedField === 'a2a-endpoint' ? '已复制' : '复制端点地址'}
                    </button>
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          <section className="ao-external-section" aria-labelledby={`${baseId}-agents-heading`}>
            <div className="ao-external-section-head">
              <h3 id={`${baseId}-agents-heading`}>已接入的外部 Agent</h3>
              <span>{safeAgents.length} 个</span>
            </div>

            {safeAgents.length === 0 ? (
              <p className="ao-external-empty" data-testid="external-agents-empty">
                <span className="ao-empty-star" aria-hidden="true">
                  ✦
                </span>
                <span>还没有外部 Agent 接入</span>
              </p>
            ) : (
              <div className="ao-external-list">
                {safeAgents.map((agent) => {
                  const capabilities = Array.isArray(agent.capabilities)
                    ? agent.capabilities.map((item) => String(item ?? '').trim()).filter(Boolean)
                    : [];
                  const lastSeen = formatTaskTime(agent.lastSeenAt);
                  return (
                    <article
                      key={agent.id}
                      className="ao-external-card"
                      data-testid="external-agent-row"
                      data-agent-id={agent.id}
                    >
                      <div className="ao-external-card-head">
                        <strong className="ao-external-card-title">
                          {agent.name || '未知 Agent'}
                        </strong>
                        <span
                          className={`ao-external-badge is-${agent.status}`}
                          data-testid="external-agent-status"
                        >
                          {agentStatusLabel(agent.status)}
                        </span>
                        <button
                          type="button"
                          className="ao-external-button is-danger"
                          data-testid="external-remove-agent"
                          disabled={actionLocked}
                          onClick={() => void runSafely(() => onRemoveAgent(agent.id))}
                        >
                          移除
                        </button>
                      </div>
                      {agent.note ? <p className="ao-external-note">{agent.note}</p> : null}
                      {capabilities.length > 0 ? (
                        <div className="ao-external-capabilities">
                          <span className="ao-external-meta">能力</span>
                          {capabilities.map((capability, index) => (
                            <span
                              key={`${capability}-${index}`}
                              className="ao-external-chip"
                              data-testid="external-agent-capability"
                            >
                              {capability}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {lastSeen ? (
                        <div className="ao-external-meta">
                          <time dateTime={agent.lastSeenAt}>最近心跳 {lastSeen}</time>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section className="ao-external-section" aria-labelledby={`${baseId}-dispatch-heading`}>
            <div className="ao-external-section-head">
              <h3 id={`${baseId}-dispatch-heading`}>派任务</h3>
            </div>

            <div className="ao-external-form">
              <label className="ao-external-field">
                <span className="ao-external-label">外部 Agent</span>
                <select
                  className="ao-external-select"
                  data-testid="external-agent-select"
                  aria-label="选择外部 Agent"
                  value={selectedAgentValue}
                  onChange={(event) => setSelectedAgentId(event.target.value)}
                >
                  {safeAgents.length === 0 ? <option value="">暂无可选外部 Agent</option> : null}
                  {safeAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name || agent.id}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ao-external-field">
                <span className="ao-external-label">任务标题</span>
                <input
                  type="text"
                  className="ao-external-input"
                  data-testid="external-task-title"
                  placeholder="任务标题（可选）"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </label>

              <label className="ao-external-field">
                <span className="ao-external-label">任务说明</span>
                <textarea
                  className="ao-external-textarea"
                  data-testid="external-task-prompt"
                  placeholder="任务说明：告诉对方 Agent 要做什么…"
                  maxLength={8000}
                  rows={4}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              </label>

              {validationError ? (
                <p className="ao-external-validation" data-testid="external-task-validation">
                  {validationError}
                </p>
              ) : null}

              <div className="ao-external-form-actions">
                <button
                  type="button"
                  className="ao-external-button is-primary"
                  data-testid="external-dispatch-task"
                  disabled={
                    actionLocked ||
                    submitting ||
                    safeAgents.length === 0 ||
                    Boolean(validationError)
                  }
                  aria-busy={submitting ? true : undefined}
                  onClick={() => void handleDispatch()}
                >
                  派发任务
                </button>
              </div>
            </div>
          </section>

          <section className="ao-external-section" aria-labelledby={`${baseId}-tasks-heading`}>
            <div className="ao-external-section-head">
              <h3 id={`${baseId}-tasks-heading`}>任务与结果</h3>
              <span>{sortedTasks.length} 个</span>
            </div>

            {sortedTasks.length === 0 ? (
              <p className="ao-external-empty" data-testid="external-tasks-empty">
                <span className="ao-empty-star" aria-hidden="true">
                  ✦
                </span>
                <span>还没有任务</span>
              </p>
            ) : (
              <div className="ao-external-list">
                {sortedTasks.map((task) => {
                  const needsAck = ackPendingIds.has(task.id);
                  const createdAt = formatTaskTime(task.createdAt);
                  const completedAt = formatTaskTime(task.completedAt);
                  return (
                    <article
                      key={task.id}
                      className={`ao-external-card ao-external-task is-task-${task.status}`}
                      data-testid="external-task-row"
                      data-task-id={task.id}
                    >
                      <div className="ao-external-card-head">
                        <strong className="ao-external-card-title">
                          {task.title || '（无标题）'}
                        </strong>
                        <span
                          className={`ao-external-badge is-task-${task.status}`}
                          data-testid="external-task-status"
                        >
                          {taskStatusLabel(task.status)}
                        </span>
                        {needsAck ? (
                          <span
                            className="ao-external-badge is-pending-ack"
                            data-testid="external-task-unacked"
                          >
                            未确认
                          </span>
                        ) : null}
                      </div>
                      <div className="ao-external-task-meta">
                        <span className="ao-external-meta" data-testid="external-task-agent">
                          {agentNameById(safeAgents, task.agentId)}
                        </span>
                        {createdAt ? (
                          <time className="ao-external-meta" dateTime={task.createdAt}>
                            {createdAt}
                          </time>
                        ) : null}
                        {completedAt ? (
                          <span className="ao-external-meta">完成于 {completedAt}</span>
                        ) : null}
                      </div>
                      {task.result ? (
                        <pre
                          className="ao-external-pre ao-external-output"
                          data-testid="external-task-output"
                        >
                          {task.result.output}
                        </pre>
                      ) : null}
                      {needsAck ? (
                        <div className="ao-external-task-actions">
                          <button
                            type="button"
                            className="ao-external-button is-primary"
                            data-testid="external-ack-task"
                            disabled={actionLocked}
                            onClick={() => void runSafely(() => onAckTask(task.id))}
                          >
                            知道了
                          </button>
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </Modal>
  );
}
