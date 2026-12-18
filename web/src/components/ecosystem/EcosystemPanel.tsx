import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type {
  AgentCatalogResponse,
  Automation,
  AutomationRun,
  CreateAutomationBody,
  CreateMcpServerBody,
  ExtensionCatalogResponse,
  McpServer,
  Workspace
} from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  actionLabel,
  automationRunActionLabel,
  automationRunStatusLabel,
  automationRunTriggerLabel,
  ecosystemErrorText,
  formatDateTime,
  formatInterval,
  mcpSecretKeys,
  mcpTransportSummary,
  parseArgLines,
  parseKeyValueLines,
  triggerLabel,
  type EcosystemTab
} from './ecosystemUtils';
import './ecosystem.css';

export interface EcosystemPanelProps {
  open: boolean;
  onClose: () => void;
  workspaces?: Workspace[];
}

interface AutomationFormState {
  name: string;
  description: string;
  triggerType: 'interval' | 'webhook';
  everySeconds: string;
  actionType: 'start_workflow' | 'create_run';
  workflowId: string;
  workspaceId: string;
  baseBranch: string;
  objective: string;
}

interface McpFormState {
  name: string;
  description: string;
  scope: 'global' | 'workspace';
  workspaceId: string;
  transport: 'http' | 'stdio';
  url: string;
  command: string;
  argsText: string;
  envText: string;
  headersText: string;
}

const EMPTY_AUTOMATION_FORM: AutomationFormState = {
  name: '',
  description: '',
  triggerType: 'interval',
  everySeconds: '60',
  actionType: 'create_run',
  workflowId: '',
  workspaceId: '',
  baseBranch: '',
  objective: '来自自动化 {{title}}'
};

const EMPTY_MCP_FORM: McpFormState = {
  name: '',
  description: '',
  scope: 'global',
  workspaceId: '',
  transport: 'http',
  url: '',
  command: '',
  argsText: '',
  envText: '',
  headersText: ''
};

function defaultAutomationForm(workspaceId = ''): AutomationFormState {
  return { ...EMPTY_AUTOMATION_FORM, workspaceId };
}

function automationFormFromAutomation(
  automation: Automation,
  workspaces: Workspace[]
): AutomationFormState {
  const interval = Number(automation.trigger?.everySeconds);
  return {
    name: automation.name || '',
    description: automation.description || '',
    triggerType: automation.trigger?.type === 'webhook' ? 'webhook' : 'interval',
    everySeconds:
      Number.isFinite(interval) && interval > 0
        ? String(interval)
        : EMPTY_AUTOMATION_FORM.everySeconds,
    actionType: automation.action?.type === 'start_workflow' ? 'start_workflow' : 'create_run',
    workflowId:
      automation.action?.type === 'start_workflow'
        ? String(automation.action.workflowId || '')
        : '',
    workspaceId:
      automation.action?.type === 'start_workflow'
        ? ''
        : String(automation.action?.workspaceId || workspaces[0]?.id || ''),
    baseBranch:
      automation.action?.type === 'create_run' ? String(automation.action.baseBranch || '') : '',
    objective:
      automation.action?.type === 'create_run' ? String(automation.action.objective || '') : ''
  };
}

function TabsIcon({ name }: { name: 'automations' | 'extensions' | 'agents' }) {
  const common = {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  };
  if (name === 'automations') {
    return (
      <svg {...common}>
        <path d="M9.2 1.6 3.4 9h3.8l-.5 5.4L12.6 7H8.7z" />
      </svg>
    );
  }
  if (name === 'extensions') {
    return (
      <svg {...common}>
        <rect x="2.2" y="2.2" width="5" height="5" rx="1.2" />
        <rect x="8.8" y="2.2" width="5" height="5" rx="1.2" />
        <rect x="2.2" y="8.8" width="5" height="5" rx="1.2" />
        <path d="M11.3 8.8v5M8.8 11.3h5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="8" cy="5" r="2.6" />
      <path d="M3 13.2c.6-2.4 2.5-3.8 5-3.8s4.4 1.4 5 3.8" />
    </svg>
  );
}

function OrbitMini() {
  return (
    <span className="ao-eco-orbit" aria-hidden="true">
      <svg viewBox="0 0 44 44" className="ao-eco-orbit-svg">
        <circle cx="22" cy="22" r="17" className="ao-eco-orbit-ring" />
        <circle cx="22" cy="22" r="10" className="ao-eco-orbit-ring ao-eco-orbit-ring--dash" />
        <g className="ao-eco-orbit-dot ao-eco-orbit-dot--a">
          <circle cx="22" cy="5" r="3.6" />
        </g>
        <g className="ao-eco-orbit-dot ao-eco-orbit-dot--b">
          <circle cx="22" cy="5" r="2.8" />
        </g>
        <circle cx="22" cy="22" r="4" className="ao-eco-orbit-core" />
      </svg>
    </span>
  );
}

export function EcosystemPanel({ open, onClose, workspaces = [] }: EcosystemPanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const requestSeq = useRef(0);

  const [tab, setTab] = useState<EcosystemTab>('automations');
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [catalog, setCatalog] = useState<ExtensionCatalogResponse>({
    builtinSkills: [],
    installedSkills: [],
    mcpServers: [],
    plugins: []
  });
  const [agentCatalog, setAgentCatalog] = useState<AgentCatalogResponse>({
    agents: [],
    knownCount: 0,
    availableCount: 0
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const [automationFormOpen, setAutomationFormOpen] = useState(false);
  const [automationEditingId, setAutomationEditingId] = useState('');
  const [automationForm, setAutomationForm] = useState<AutomationFormState>(EMPTY_AUTOMATION_FORM);
  const [automationFormError, setAutomationFormError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [webhookUrls, setWebhookUrls] = useState<Record<string, string>>({});

  const [mcpFormOpen, setMcpFormOpen] = useState(false);
  const [mcpForm, setMcpForm] = useState<McpFormState>(EMPTY_MCP_FORM);
  const [mcpFormError, setMcpFormError] = useState('');
  const automationSubmittingRef = useRef(false);
  const mcpSubmittingRef = useRef(false);

  const loadAll = useCallback(async (silent = false) => {
    const seq = ++requestSeq.current;
    if (!silent) setLoading(true);
    setError('');
    try {
      const [automationsRes, runsRes, catalogRes, agentsRes] = await Promise.allSettled([
        api.listAutomations(),
        api.listAutomationRuns({ limit: 20 }),
        api.getExtensionCatalog(),
        api.getAgentCatalog()
      ]);
      if (seq !== requestSeq.current) return;
      const failures: string[] = [];
      if (automationsRes.status === 'fulfilled') {
        setAutomations(automationsRes.value.automations || []);
      } else {
        failures.push(`自动化：${ecosystemErrorText(automationsRes.reason)}`);
      }
      if (runsRes.status === 'fulfilled') setRuns(runsRes.value.runs || []);
      if (catalogRes.status === 'fulfilled') {
        const value = catalogRes.value;
        setCatalog({
          builtinSkills: value.builtinSkills || [],
          installedSkills: value.installedSkills || [],
          skillsDir: value.skillsDir,
          mcpServers: value.mcpServers || [],
          plugins: value.plugins || []
        });
      } else {
        failures.push(`扩展目录：${ecosystemErrorText(catalogRes.reason)}`);
      }
      if (agentsRes.status === 'fulfilled') {
        setAgentCatalog(agentsRes.value);
      } else {
        failures.push(`Agent 目录：${ecosystemErrorText(agentsRes.reason)}`);
      }
      if (failures.length) setError(failures.join('；'));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setNotice('');
    setError('');
    setAutomationFormError('');
    setMcpFormError('');
    setConfirmDeleteId('');
    setWebhookUrls({});
    setAutomationFormOpen(false);
    setAutomationEditingId('');
    setAutomationForm(EMPTY_AUTOMATION_FORM);
    setMcpFormOpen(false);
    void loadAll();
  }, [open, loadAll]);

  useEffect(() => {
    if (!open) return;
    setAutomationForm((previous) =>
      previous.workspaceId || !workspaces.length
        ? previous
        : { ...previous, workspaceId: workspaces[0].id }
    );
    setMcpForm((previous) =>
      previous.workspaceId || !workspaces.length
        ? previous
        : { ...previous, workspaceId: workspaces[0].id }
    );
  }, [open, workspaces]);

  function setBusyKey(key: string, value: boolean) {
    setBusy((previous) => ({ ...previous, [key]: value }));
  }

  function resetAutomationForm(workspaceId = workspaces[0]?.id || '') {
    setAutomationEditingId('');
    setAutomationForm(defaultAutomationForm(workspaceId));
    setAutomationFormOpen(false);
    setAutomationFormError('');
  }

  function toggleAutomationForm() {
    if (automationFormOpen) {
      resetAutomationForm(workspaces[0]?.id || '');
      return;
    }
    setAutomationEditingId('');
    setAutomationForm(defaultAutomationForm(workspaces[0]?.id || ''));
    setAutomationFormError('');
    setAutomationFormOpen(true);
  }

  function openAutomationEdit(automation: Automation) {
    setAutomationEditingId(automation.id);
    setAutomationForm(automationFormFromAutomation(automation, workspaces));
    setAutomationFormOpen(true);
    setAutomationFormError('');
    setNotice('');
    setConfirmDeleteId('');
  }

  function cancelAutomationEdit() {
    if (automationSubmittingRef.current) return;
    resetAutomationForm(workspaces[0]?.id || automationForm.workspaceId);
  }

  async function toggleAutomation(automation: Automation) {
    setBusyKey(`auto:${automation.id}`, true);
    setError('');
    try {
      await api.updateAutomation(automation.id, { enabled: !automation.enabled });
      setNotice(
        automation.enabled ? `已停用「${automation.name}」` : `已启用「${automation.name}」`
      );
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`auto:${automation.id}`, false);
    }
  }

  async function runAutomation(automation: Automation) {
    setBusyKey(`run:${automation.id}`, true);
    setError('');
    setNotice('');
    try {
      await api.runAutomation(automation.id);
      setNotice(`已触发「${automation.name}」`);
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`run:${automation.id}`, false);
    }
  }

  async function rotateWebhook(automation: Automation) {
    setBusyKey(`rotate:${automation.id}`, true);
    setError('');
    try {
      const response = await api.rotateAutomationWebhook(automation.id);
      if (response.webhookUrl) {
        setWebhookUrls((previous) => ({ ...previous, [automation.id]: response.webhookUrl || '' }));
      }
      setNotice(`已轮换「${automation.name}」的 Webhook 地址（仅显示一次）`);
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`rotate:${automation.id}`, false);
    }
  }

  async function deleteAutomation(automation: Automation) {
    setBusyKey(`auto:${automation.id}`, true);
    setError('');
    try {
      await api.deleteAutomation(automation.id);
      setConfirmDeleteId('');
      if (automationEditingId === automation.id) {
        resetAutomationForm(workspaces[0]?.id || '');
      }
      setNotice(`已删除「${automation.name}」`);
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`auto:${automation.id}`, false);
    }
  }

  async function submitAutomation(event: FormEvent) {
    event.preventDefault();
    if (automationSubmittingRef.current) return;
    setAutomationFormError('');
    try {
      const editingId = automationEditingId;
      const editingAutomation = editingId
        ? automations.find((item) => item.id === editingId)
        : undefined;
      const name = automationForm.name.trim();
      if (!name) throw new Error('请填写自动化名称');
      if (name.length > 120) throw new Error('自动化名称不能超过 120 个字符');
      if (automationForm.description.trim().length > 500) {
        throw new Error('描述不能超过 500 个字符');
      }
      if (automationForm.triggerType !== 'interval' && automationForm.triggerType !== 'webhook') {
        throw new Error('请选择定时运行或 Webhook 触发');
      }
      const intervalSeconds = Number(automationForm.everySeconds);
      if (
        automationForm.triggerType === 'interval' &&
        (!Number.isInteger(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 604800)
      ) {
        throw new Error('运行间隔必须是 1 到 604800 之间的整数秒数');
      }
      const trigger: CreateAutomationBody['trigger'] =
        automationForm.triggerType === 'webhook'
          ? { type: 'webhook' }
          : { type: 'interval', everySeconds: intervalSeconds };
      if (
        automationForm.actionType !== 'start_workflow' &&
        automationForm.actionType !== 'create_run'
      ) {
        throw new Error('请选择有效的自动化动作');
      }
      let action: CreateAutomationBody['action'];
      if (automationForm.actionType === 'start_workflow') {
        const workflowId = automationForm.workflowId.trim();
        if (!workflowId) throw new Error('请填写要启动的工作流编号');
        action = {
          type: 'start_workflow',
          workflowId,
          ...(editingAutomation?.action?.type === 'start_workflow' &&
          editingAutomation.action.payload
            ? { payload: editingAutomation.action.payload }
            : {})
        };
      } else {
        const workspaceId = automationForm.workspaceId.trim();
        if (!workspaceId) throw new Error('请选择或填写要创建运行的工作区');
        action = {
          type: 'create_run',
          workspaceId,
          ...(automationForm.baseBranch.trim()
            ? { baseBranch: automationForm.baseBranch.trim() }
            : {}),
          ...(automationForm.objective.trim() ? { objective: automationForm.objective.trim() } : {})
        };
      }
      automationSubmittingRef.current = true;
      setBusyKey('automation:form', true);
      const payload = {
        name,
        description: automationForm.description.trim(),
        trigger,
        action
      };
      if (editingId) {
        await api.updateAutomation(editingId, payload);
        if (trigger.type !== 'webhook') {
          setWebhookUrls((previous) => {
            if (!(editingId in previous)) return previous;
            const next = { ...previous };
            delete next[editingId];
            return next;
          });
        }
        setNotice(`已更新自动化「${name}」`);
      } else {
        const response = await api.createAutomation({ ...payload, enabled: true });
        if (response.webhookUrl) {
          setWebhookUrls((previous) => ({
            ...previous,
            [response.automation.id]: response.webhookUrl || ''
          }));
        }
        setNotice(`已创建自动化「${name}」`);
      }
      resetAutomationForm(workspaces[0]?.id || automationForm.workspaceId);
      await loadAll(true);
    } catch (err) {
      setAutomationFormError(ecosystemErrorText(err));
    } finally {
      automationSubmittingRef.current = false;
      setBusyKey('automation:form', false);
    }
  }

  async function installSkill(skillId: string, skillName: string) {
    setBusyKey(`skill:${skillId}`, true);
    setError('');
    try {
      await api.installBuiltinSkill(skillId);
      setNotice(`已安装内置 Skill「${skillName}」`);
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`skill:${skillId}`, false);
    }
  }

  async function toggleMcp(server: McpServer) {
    setBusyKey(`mcp:${server.id}`, true);
    setError('');
    try {
      await api.updateMcpServer(server.id, { enabled: !server.enabled });
      setNotice(server.enabled ? `已停用 MCP「${server.name}」` : `已启用 MCP「${server.name}」`);
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`mcp:${server.id}`, false);
    }
  }

  async function deleteMcp(server: McpServer) {
    setBusyKey(`mcp:${server.id}`, true);
    setError('');
    try {
      await api.deleteMcpServer(server.id);
      setConfirmDeleteId('');
      setNotice(`已删除 MCP「${server.name}」`);
      await loadAll(true);
    } catch (err) {
      setError(ecosystemErrorText(err));
    } finally {
      setBusyKey(`mcp:${server.id}`, false);
    }
  }

  async function submitMcp(event: FormEvent) {
    event.preventDefault();
    if (mcpSubmittingRef.current) return;
    setMcpFormError('');
    try {
      const name = mcpForm.name.trim();
      if (!name) throw new Error('请填写 MCP 服务器名称');
      if (name.length > 80) throw new Error('MCP 服务器名称不能超过 80 个字符');
      const body: CreateMcpServerBody = {
        name,
        description: mcpForm.description.trim(),
        scope: mcpForm.scope,
        transport: mcpForm.transport,
        enabled: true
      };
      if (mcpForm.scope === 'workspace') {
        const workspaceId = mcpForm.workspaceId.trim();
        if (!workspaceId) throw new Error('请选择要应用这个 MCP 服务器的工作区');
        body.workspaceId = workspaceId;
      }
      if (mcpForm.transport === 'http') {
        const url = mcpForm.url.trim();
        if (!url) throw new Error('请填写 HTTP 服务地址（URL）');
        if (!/^https?:\/\//i.test(url)) {
          throw new Error('HTTP 服务地址（URL）需以 http:// 或 https:// 开头');
        }
        body.url = url;
      } else {
        const command = mcpForm.command.trim();
        if (!command) throw new Error('请填写本地启动命令（例如 npx 或 python3）');
        body.command = command;
        body.args = parseArgLines(mcpForm.argsText);
      }
      const headers = parseKeyValueLines(mcpForm.headersText, ':');
      if (Object.keys(headers).length) body.headers = headers;
      const env = parseKeyValueLines(mcpForm.envText, '=');
      if (Object.keys(env).length) body.env = env;
      mcpSubmittingRef.current = true;
      setBusyKey('mcp:form', true);
      await api.createMcpServer(body);
      setMcpForm({ ...EMPTY_MCP_FORM, workspaceId: mcpForm.workspaceId });
      setMcpFormOpen(false);
      setNotice(`已创建 MCP 服务器「${name}」`);
      await loadAll(true);
    } catch (err) {
      setMcpFormError(ecosystemErrorText(err));
    } finally {
      mcpSubmittingRef.current = false;
      setBusyKey('mcp:form', false);
    }
  }

  const installedBuiltin = catalog.builtinSkills.filter((skill) => skill.installed).length;
  const mcpCount = catalog.mcpServers.length;
  const busyAny = loading || Object.values(busy).some(Boolean);
  const intervalValue = Number(automationForm.everySeconds);
  const intervalPreview =
    automationForm.triggerType === 'interval' &&
    Number.isInteger(intervalValue) &&
    intervalValue >= 1 &&
    intervalValue <= 604800
      ? formatInterval(intervalValue)
      : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      dialogClassName="ao-ecosystem-dialog ao-modal--lg"
      overlayClassName="ao-ecosystem-overlay"
      ariaBusy={busyAny || undefined}
      testId="ecosystem-panel"
      overlayTestId="ecosystem-overlay"
    >
      <div className="ao-eco-shell">
        <div className="ao-eco-aurora" aria-hidden="true">
          <span className="ao-eco-aurora-blob ao-eco-aurora-blob--a" />
          <span className="ao-eco-aurora-blob ao-eco-aurora-blob--b" />
        </div>

        <header className="ao-eco-hero">
          <div className="ao-eco-hero-main">
            <OrbitMini />
            <div className="ao-eco-hero-copy">
              <span className="ao-eco-eyebrow">ECOSYSTEM CONTROL · 生态中枢</span>
              <h2 id={titleId}>生态中心</h2>
              <p id={descriptionId} className="ao-eco-hero-sub">
                本机自动化、Skills / MCP 注册表与本机 Agent 能力目录
              </p>
            </div>
          </div>
          <div className="ao-eco-stats">
            <div className="ao-eco-stat">
              <span>自动化</span>
              <strong>{automations.length}</strong>
            </div>
            <div className="ao-eco-stat ao-eco-stat--ok">
              <span>内置技能</span>
              <strong>
                {installedBuiltin}/{catalog.builtinSkills.length}
              </strong>
            </div>
            <div className="ao-eco-stat">
              <span>MCP</span>
              <strong>{mcpCount}</strong>
            </div>
            <div className="ao-eco-stat ao-eco-stat--accent">
              <span>可用 Agent</span>
              <strong>
                {agentCatalog.availableCount ?? 0}/{agentCatalog.knownCount ?? 0}
              </strong>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-eco-close"
            aria-label="关闭生态中心"
            title="关闭生态中心"
            data-testid="ecosystem-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-eco-tabs" role="tablist" aria-label="生态中心分区">
          {(
            [
              { id: 'automations', label: '自动化', hint: `${automations.length}` },
              { id: 'extensions', label: '扩展与 MCP', hint: `${mcpCount}` },
              { id: 'agents', label: 'Agent 目录', hint: `${agentCatalog.availableCount ?? 0}` }
            ] as Array<{ id: EcosystemTab; label: string; hint: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`ao-eco-tab${tab === item.id ? ' is-active' : ''}`}
              data-testid={`ecosystem-tab-${item.id}`}
              onClick={() => setTab(item.id)}
            >
              <TabsIcon name={item.id} />
              <span>{item.label}</span>
              <em>{item.hint}</em>
            </button>
          ))}
          <button
            type="button"
            className="ao-eco-button ao-eco-refresh"
            data-testid="ecosystem-refresh"
            disabled={busyAny}
            aria-busy={loading || undefined}
            onClick={() => {
              void loadAll();
            }}
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>

        {error ? (
          <div className="ao-eco-alert" role="alert" data-testid="ecosystem-error">
            {error}
          </div>
        ) : null}
        {notice ? (
          <p className="ao-eco-notice" role="status" data-testid="ecosystem-notice">
            {notice}
          </p>
        ) : null}

        <div className="ao-eco-body">
          {tab === 'automations' ? (
            <section className="ao-eco-panel" aria-label="自动化">
              <div className="ao-eco-section-head">
                <div>
                  <h3>自动化</h3>
                  <p>按固定时间自动执行，或在收到 Webhook 时创建工作区任务、启动已有工作流</p>
                </div>
                <button
                  type="button"
                  className="ao-eco-button is-primary"
                  data-testid="ecosystem-new-automation"
                  aria-expanded={automationFormOpen}
                  onClick={toggleAutomationForm}
                >
                  {automationFormOpen ? '收起表单' : '新建自动化'}
                </button>
              </div>

              {automationFormOpen ? (
                <form
                  className={`ao-eco-form${automationEditingId ? ' is-editing' : ''}`}
                  data-testid="automation-form"
                  onSubmit={(event) => {
                    void submitAutomation(event);
                  }}
                >
                  <div className="ao-eco-form-head">
                    <strong>{automationEditingId ? '编辑自动化' : '新建自动化'}</strong>
                    <span>
                      {automationEditingId
                        ? '修改后会立即更新这条自动化，启用状态保持不变。'
                        : '先选择何时触发，再选择要执行的动作。'}
                    </span>
                  </div>
                  <div className="ao-eco-form-grid">
                    <label>
                      <span>自动化名称</span>
                      <input
                        data-testid="automation-name"
                        value={automationForm.name}
                        aria-required="true"
                        placeholder="例如：每晚发布前检查"
                        onChange={(event) =>
                          setAutomationForm({ ...automationForm, name: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      <span>描述（可选）</span>
                      <input
                        data-testid="automation-description"
                        value={automationForm.description}
                        placeholder="简单说明这条自动化的用途"
                        onChange={(event) =>
                          setAutomationForm({ ...automationForm, description: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      <span>什么时候运行</span>
                      <select
                        data-testid="automation-trigger-type"
                        value={automationForm.triggerType}
                        onChange={(event) =>
                          setAutomationForm({
                            ...automationForm,
                            triggerType: event.target.value as AutomationFormState['triggerType']
                          })
                        }
                      >
                        <option value="interval">定时运行（按固定间隔）</option>
                        <option value="webhook">收到 Webhook 请求时运行</option>
                      </select>
                    </label>
                    {automationForm.triggerType === 'interval' ? (
                      <label>
                        <span>运行间隔（秒）</span>
                        <input
                          data-testid="automation-every-seconds"
                          type="number"
                          min={1}
                          max={604800}
                          value={automationForm.everySeconds}
                          placeholder="3600"
                          onChange={(event) =>
                            setAutomationForm({
                              ...automationForm,
                              everySeconds: event.target.value
                            })
                          }
                        />
                        <small className="ao-eco-form-help">
                          按秒填写，例如每 1 小时填 3600。
                          {intervalPreview
                            ? `当前将每 ${intervalPreview}运行一次。`
                            : '可填写 1 到 604800 之间的整数。'}
                        </small>
                      </label>
                    ) : null}
                    <label>
                      <span>要执行的动作</span>
                      <select
                        data-testid="automation-action-type"
                        value={automationForm.actionType}
                        onChange={(event) => {
                          const actionType = event.target
                            .value as AutomationFormState['actionType'];
                          setAutomationForm({
                            ...automationForm,
                            actionType,
                            workspaceId:
                              actionType === 'create_run' && !automationForm.workspaceId
                                ? workspaces[0]?.id || ''
                                : automationForm.workspaceId
                          });
                        }}
                      >
                        <option value="create_run">创建一条新的运行任务</option>
                        <option value="start_workflow">启动已保存的工作流</option>
                      </select>
                    </label>
                    {automationForm.actionType === 'start_workflow' ? (
                      <label>
                        <span>要启动的工作流编号</span>
                        <input
                          data-testid="automation-workflow-id"
                          value={automationForm.workflowId}
                          placeholder="例如：wf-111111111111"
                          onChange={(event) =>
                            setAutomationForm({ ...automationForm, workflowId: event.target.value })
                          }
                        />
                        <small className="ao-eco-form-help">
                          可在「工作流」面板的已保存流程中找到。
                        </small>
                      </label>
                    ) : (
                      <>
                        <label>
                          <span>目标工作区</span>
                          {workspaces.length ? (
                            <select
                              data-testid="automation-workspace"
                              value={automationForm.workspaceId}
                              onChange={(event) =>
                                setAutomationForm({
                                  ...automationForm,
                                  workspaceId: event.target.value
                                })
                              }
                            >
                              <option value="">请选择</option>
                              {workspaces.map((workspace) => (
                                <option key={workspace.id} value={workspace.id}>
                                  {workspace.name || workspace.id}
                                </option>
                              ))}
                              {automationForm.workspaceId &&
                              !workspaces.some(
                                (workspace) => workspace.id === automationForm.workspaceId
                              ) ? (
                                <option value={automationForm.workspaceId}>
                                  {automationForm.workspaceId}（当前）
                                </option>
                              ) : null}
                            </select>
                          ) : (
                            <input
                              data-testid="automation-workspace"
                              value={automationForm.workspaceId}
                              placeholder="ws-..."
                              onChange={(event) =>
                                setAutomationForm({
                                  ...automationForm,
                                  workspaceId: event.target.value
                                })
                              }
                            />
                          )}
                          <small className="ao-eco-form-help">
                            默认使用第一个工作区，可在上面修改。
                          </small>
                        </label>
                        <label>
                          <span>从哪个分支开始（可选）</span>
                          <input
                            data-testid="automation-base-branch"
                            value={automationForm.baseBranch}
                            placeholder="例如：dev"
                            onChange={(event) =>
                              setAutomationForm({
                                ...automationForm,
                                baseBranch: event.target.value
                              })
                            }
                          />
                          <small className="ao-eco-form-help">留空则使用工作区默认分支。</small>
                        </label>
                        <label className="ao-eco-form-wide">
                          <span>任务目标模板（可选）</span>
                          <input
                            data-testid="automation-objective"
                            value={automationForm.objective}
                            placeholder="例如：检查 {{title}} 的回归结果"
                            onChange={(event) =>
                              setAutomationForm({
                                ...automationForm,
                                objective: event.target.value
                              })
                            }
                          />
                          <small className="ao-eco-form-help">
                            支持 {'{{title}}'} 等占位符；Webhook 触发时会替换为请求里的同名字段。
                          </small>
                        </label>
                      </>
                    )}
                  </div>
                  {automationFormError ? (
                    <p
                      className="ao-eco-form-error"
                      role="alert"
                      data-testid="automation-form-error"
                    >
                      {automationFormError}
                    </p>
                  ) : null}
                  <div className="ao-eco-form-actions">
                    <button
                      type="submit"
                      className="ao-eco-button is-primary"
                      data-testid="automation-submit"
                      disabled={Boolean(busy['automation:form'])}
                      aria-busy={busy['automation:form'] || undefined}
                    >
                      {busy['automation:form']
                        ? automationEditingId
                          ? '保存中…'
                          : '创建中…'
                        : automationFormError
                          ? automationEditingId
                            ? '重试保存'
                            : '重试创建'
                          : automationEditingId
                            ? '保存修改'
                            : '创建自动化'}
                    </button>
                    <button
                      type="button"
                      className="ao-eco-button"
                      data-testid="automation-cancel"
                      disabled={Boolean(busy['automation:form'])}
                      onClick={cancelAutomationEdit}
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : null}

              {automations.length ? (
                <div className="ao-eco-cards">
                  {automations.map((automation) => {
                    const itemBusy =
                      Boolean(busy[`auto:${automation.id}`]) ||
                      Boolean(busy[`run:${automation.id}`]) ||
                      Boolean(busy[`rotate:${automation.id}`]);
                    const confirming = confirmDeleteId === `auto:${automation.id}`;
                    const editing = automationEditingId === automation.id;
                    const deleting = confirming && Boolean(busy[`auto:${automation.id}`]);
                    return (
                      <article
                        key={automation.id}
                        className={`ao-eco-card${automation.enabled ? '' : ' is-disabled'}${
                          editing ? ' is-editing' : ''
                        }`}
                        data-testid={`automation-card-${automation.id}`}
                      >
                        <div className="ao-eco-card-head">
                          <div className="ao-eco-card-title">
                            <strong>{automation.name}</strong>
                            <span>{automation.description || automation.id}</span>
                          </div>
                          <span
                            className={`ao-eco-badge${
                              automation.enabled ? ' ao-eco-badge--ok' : ' ao-eco-badge--muted'
                            }`}
                          >
                            {automation.enabled ? '已启用' : '已停用'}
                          </span>
                        </div>
                        <div className="ao-eco-tags">
                          <span className="ao-eco-tag">{triggerLabel(automation.trigger)}</span>
                          <span className="ao-eco-tag">{actionLabel(automation.action)}</span>
                          {automation.trigger.type === 'webhook' ? (
                            <span className="ao-eco-tag">
                              {automation.trigger.webhookConfigured
                                ? 'Webhook 已配置'
                                : 'Webhook 未配置'}
                            </span>
                          ) : null}
                        </div>
                        <div className="ao-eco-meta-row">
                          <span>触发 {automation.triggerCount ?? 0} 次</span>
                          <span>最近触发 {formatDateTime(automation.lastTriggeredAt)}</span>
                        </div>
                        {webhookUrls[automation.id] ? (
                          <div
                            className="ao-eco-webhook"
                            data-testid={`automation-webhook-${automation.id}`}
                          >
                            <code>{webhookUrls[automation.id]}</code>
                            <button
                              type="button"
                              className="ao-eco-button"
                              onClick={() => {
                                const url = webhookUrls[automation.id];
                                if (navigator.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(url).then(
                                    () => setNotice('Webhook 地址已复制'),
                                    () => setNotice('复制失败，请手动选择复制')
                                  );
                                } else {
                                  setNotice('当前环境不支持剪贴板，请手动复制');
                                }
                              }}
                            >
                              复制
                            </button>
                          </div>
                        ) : null}
                        <div className="ao-eco-card-actions">
                          <button
                            type="button"
                            className="ao-eco-button"
                            data-testid={`automation-edit-${automation.id}`}
                            aria-label={`编辑自动化 ${automation.name}`}
                            disabled={itemBusy || Boolean(busy['automation:form'])}
                            onClick={() => openAutomationEdit(automation)}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="ao-eco-button"
                            data-testid={`automation-toggle-${automation.id}`}
                            disabled={itemBusy}
                            onClick={() => {
                              void toggleAutomation(automation);
                            }}
                          >
                            {automation.enabled ? '停用' : '启用'}
                          </button>
                          <button
                            type="button"
                            className="ao-eco-button is-primary"
                            data-testid={`automation-run-${automation.id}`}
                            disabled={itemBusy || !automation.enabled}
                            title={automation.enabled ? '立即触发一次' : '请先启用'}
                            onClick={() => {
                              void runAutomation(automation);
                            }}
                          >
                            {busy[`run:${automation.id}`] ? '触发中…' : '立即运行'}
                          </button>
                          {automation.trigger.type === 'webhook' ? (
                            <button
                              type="button"
                              className="ao-eco-button"
                              data-testid={`automation-rotate-${automation.id}`}
                              disabled={itemBusy}
                              onClick={() => {
                                void rotateWebhook(automation);
                              }}
                            >
                              {busy[`rotate:${automation.id}`] ? '轮换中…' : '轮换 Webhook'}
                            </button>
                          ) : null}
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                className="ao-eco-button is-danger"
                                data-testid={`automation-confirm-delete-${automation.id}`}
                                disabled={itemBusy}
                                onClick={() => {
                                  void deleteAutomation(automation);
                                }}
                              >
                                {deleting ? '删除中…' : '确认删除自动化'}
                              </button>
                              <button
                                type="button"
                                className="ao-eco-button"
                                disabled={itemBusy}
                                onClick={() => setConfirmDeleteId('')}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="ao-eco-button is-ghost-danger"
                              data-testid={`automation-delete-${automation.id}`}
                              disabled={itemBusy}
                              onClick={() => setConfirmDeleteId(`auto:${automation.id}`)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="ao-eco-empty" data-testid="automation-empty">
                  <span aria-hidden="true">⚡</span>
                  <p>还没有自动化。点击「新建自动化」绑定定时或 Webhook 触发。</p>
                </div>
              )}

              <div className="ao-eco-subsection" data-testid="automation-runs">
                <div className="ao-eco-subhead">
                  <h4>最近执行</h4>
                  <span>{runs.length} 条</span>
                </div>
                {runs.length ? (
                  <div className="ao-eco-runs">
                    {runs.map((run) => (
                      <div className="ao-eco-run" key={run.id}>
                        <span
                          className={`ao-eco-badge${
                            run.status === 'ok'
                              ? ' ao-eco-badge--ok'
                              : run.status === 'failed'
                                ? ' ao-eco-badge--fail'
                                : ' ao-eco-badge--muted'
                          }`}
                        >
                          {automationRunStatusLabel(run.status)}
                        </span>
                        <span className="ao-eco-run-name">
                          {run.automationName || run.automationId}
                        </span>
                        <span className="ao-eco-run-meta">
                          {automationRunTriggerLabel(run.trigger)} ·{' '}
                          {automationRunActionLabel(run.actionType)} ·{' '}
                          {formatDateTime(run.createdAt)}
                        </span>
                        {run.error ? <span className="ao-eco-run-error">{run.error}</span> : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="ao-eco-subempty">暂无执行记录</p>
                )}
              </div>
            </section>
          ) : null}

          {tab === 'extensions' ? (
            <section className="ao-eco-panel" aria-label="扩展与 MCP">
              <div className="ao-eco-section-head">
                <div>
                  <h3>内置 Skills</h3>
                  <p>版本化指南可显式安装到工作台 state/skills，不写入全局 ~/.claude</p>
                </div>
              </div>
              <div className="ao-eco-cards">
                {catalog.builtinSkills.map((skill) => (
                  <article
                    className="ao-eco-card"
                    key={skill.id}
                    data-testid={`builtin-skill-${skill.id}`}
                  >
                    <div className="ao-eco-card-head">
                      <div className="ao-eco-card-title">
                        <strong>{skill.name}</strong>
                        <span>
                          {skill.id} · v{skill.version || '1.0.0'}
                        </span>
                      </div>
                      <span
                        className={`ao-eco-badge${
                          skill.installed ? ' ao-eco-badge--ok' : ' ao-eco-badge--muted'
                        }`}
                      >
                        {skill.installed ? '已安装' : '未安装'}
                      </span>
                    </div>
                    <p className="ao-eco-card-desc">{skill.description}</p>
                    <div className="ao-eco-card-actions">
                      <button
                        type="button"
                        className="ao-eco-button is-primary"
                        data-testid={`skill-install-${skill.id}`}
                        disabled={skill.installed || Boolean(busy[`skill:${skill.id}`])}
                        onClick={() => {
                          void installSkill(skill.id, skill.name);
                        }}
                      >
                        {busy[`skill:${skill.id}`]
                          ? '安装中…'
                          : skill.installed
                            ? '已安装'
                            : '安装'}
                      </button>
                    </div>
                  </article>
                ))}
              </div>

              <div className="ao-eco-two-col">
                <div className="ao-eco-subsection">
                  <div className="ao-eco-subhead">
                    <h4>已安装 Skills</h4>
                    <span>{catalog.installedSkills.length} 个</span>
                  </div>
                  {catalog.installedSkills.length ? (
                    <div className="ao-eco-chips">
                      {catalog.installedSkills.slice(0, 24).map((skill) => (
                        <span className="ao-eco-skill-chip" key={`${skill.source}-${skill.id}`}>
                          <strong>{skill.name || skill.id}</strong>
                          <em>{skill.source || 'global'}</em>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="ao-eco-subempty">未发现已安装的 Skills</p>
                  )}
                </div>
                <div className="ao-eco-subsection">
                  <div className="ao-eco-subhead">
                    <h4>Plugins</h4>
                    <span>{catalog.plugins?.length || 0} 个</span>
                  </div>
                  {catalog.plugins?.length ? (
                    <div className="ao-eco-chips">
                      {catalog.plugins.map((plugin) => (
                        <span className="ao-eco-skill-chip" key={plugin.name}>
                          <strong>{plugin.name}</strong>
                          <em>
                            {plugin.version || '—'}
                            {plugin.enabled === false ? ' · 停用' : ''}
                          </em>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="ao-eco-subempty">未发现已安装插件</p>
                  )}
                </div>
              </div>

              <div className="ao-eco-section-head">
                <div>
                  <h3>MCP 服务器</h3>
                  <p>连接外部工具服务；密钥只保存在本机，列表里只显示 ***</p>
                </div>
                <button
                  type="button"
                  className="ao-eco-button is-primary"
                  data-testid="ecosystem-new-mcp"
                  aria-expanded={mcpFormOpen}
                  onClick={() => {
                    setMcpFormOpen((value) => !value);
                    setMcpFormError('');
                  }}
                >
                  {mcpFormOpen ? '收起表单' : '新增 MCP'}
                </button>
              </div>

              {mcpFormOpen ? (
                <form
                  className="ao-eco-form"
                  data-testid="mcp-form"
                  onSubmit={(event) => {
                    void submitMcp(event);
                  }}
                >
                  <div className="ao-eco-form-head">
                    <strong>新增 MCP 服务器</strong>
                    <span>连接远程 HTTP 服务，或在本机启动一个命令作为工具服务。</span>
                  </div>
                  <div className="ao-eco-form-grid">
                    <label>
                      <span>服务器名称</span>
                      <input
                        data-testid="mcp-name"
                        value={mcpForm.name}
                        aria-required="true"
                        placeholder="例如：github、local-browser"
                        onChange={(event) => setMcpForm({ ...mcpForm, name: event.target.value })}
                      />
                    </label>
                    <label>
                      <span>描述（可选）</span>
                      <input
                        data-testid="mcp-description"
                        value={mcpForm.description}
                        placeholder="说明这个服务能做什么（可选）"
                        onChange={(event) =>
                          setMcpForm({ ...mcpForm, description: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      <span>使用范围</span>
                      <select
                        data-testid="mcp-scope"
                        value={mcpForm.scope}
                        onChange={(event) =>
                          setMcpForm({
                            ...mcpForm,
                            scope: event.target.value as McpFormState['scope']
                          })
                        }
                      >
                        <option value="global">全局（所有工作区可用）</option>
                        <option value="workspace">仅指定工作区（覆盖同名全局配置）</option>
                      </select>
                    </label>
                    {mcpForm.scope === 'workspace' ? (
                      <label>
                        <span>应用到哪个工作区</span>
                        {workspaces.length ? (
                          <select
                            data-testid="mcp-workspace"
                            value={mcpForm.workspaceId}
                            onChange={(event) =>
                              setMcpForm({ ...mcpForm, workspaceId: event.target.value })
                            }
                          >
                            <option value="">请选择</option>
                            {workspaces.map((workspace) => (
                              <option key={workspace.id} value={workspace.id}>
                                {workspace.name || workspace.id}
                              </option>
                            ))}
                            {mcpForm.workspaceId &&
                            !workspaces.some(
                              (workspace) => workspace.id === mcpForm.workspaceId
                            ) ? (
                              <option value={mcpForm.workspaceId}>
                                {mcpForm.workspaceId}（当前）
                              </option>
                            ) : null}
                          </select>
                        ) : (
                          <input
                            data-testid="mcp-workspace"
                            value={mcpForm.workspaceId}
                            placeholder="ws-..."
                            onChange={(event) =>
                              setMcpForm({ ...mcpForm, workspaceId: event.target.value })
                            }
                          />
                        )}
                      </label>
                    ) : null}
                    <label>
                      <span>连接方式</span>
                      <select
                        data-testid="mcp-transport"
                        value={mcpForm.transport}
                        onChange={(event) =>
                          setMcpForm({
                            ...mcpForm,
                            transport: event.target.value as McpFormState['transport']
                          })
                        }
                      >
                        <option value="http">HTTP（用网址连接服务）</option>
                        <option value="stdio">stdio（在本机启动命令）</option>
                      </select>
                      <small className="ao-eco-form-help">
                        {mcpForm.transport === 'http'
                          ? '填写已经运行的 MCP 服务网址，例如 http://127.0.0.1:3000/mcp。'
                          : '填写本机可执行命令，系统会在当前工作区启动它并交换数据。'}
                      </small>
                    </label>
                    {mcpForm.transport === 'http' ? (
                      <label className="ao-eco-form-wide">
                        <span>服务地址（URL）</span>
                        <input
                          data-testid="mcp-url"
                          value={mcpForm.url}
                          placeholder="https://example.com/mcp"
                          onChange={(event) => setMcpForm({ ...mcpForm, url: event.target.value })}
                        />
                        <small className="ao-eco-form-help">
                          需要以 http:// 或 https:// 开头；不要把账号密码直接写进网址。
                        </small>
                      </label>
                    ) : (
                      <label className="ao-eco-form-wide">
                        <span>本地启动命令</span>
                        <input
                          data-testid="mcp-command"
                          value={mcpForm.command}
                          placeholder="例如：npx 或 python3"
                          onChange={(event) =>
                            setMcpForm({ ...mcpForm, command: event.target.value })
                          }
                        />
                        <small className="ao-eco-form-help">
                          命令参数在下方「凭据与高级设置」中填写，每行一个。
                        </small>
                      </label>
                    )}
                    <div
                      className="ao-eco-form-section ao-eco-form-wide"
                      data-testid="mcp-advanced-settings"
                    >
                      <div className="ao-eco-form-section-head">
                        <strong>凭据与高级设置（可选）</strong>
                        <span>密钥只用于本地连接，保存后仅显示 ***，不会回显明文。</span>
                      </div>
                      <div className="ao-eco-form-grid">
                        {mcpForm.transport === 'stdio' ? (
                          <label className="ao-eco-form-wide">
                            <span>启动参数（每行一个）</span>
                            <textarea
                              data-testid="mcp-args"
                              rows={2}
                              value={mcpForm.argsText}
                              placeholder={'-y\n@modelcontextprotocol/server-github'}
                              onChange={(event) =>
                                setMcpForm({ ...mcpForm, argsText: event.target.value })
                              }
                            />
                            <small className="ao-eco-form-help">
                              每行填写一个参数，不需要额外加引号。
                            </small>
                          </label>
                        ) : null}
                        <label>
                          <span>
                            {mcpForm.transport === 'http'
                              ? '请求头 Headers（每行 Name: Value）'
                              : '请求头 Headers（仅 HTTP 使用）'}
                          </span>
                          <textarea
                            data-testid="mcp-headers"
                            rows={2}
                            value={mcpForm.headersText}
                            placeholder="Authorization: Bearer your-token"
                            onChange={(event) =>
                              setMcpForm({ ...mcpForm, headersText: event.target.value })
                            }
                          />
                          <small className="ao-eco-form-help">
                            {mcpForm.transport === 'http'
                              ? '用于 HTTP 请求头，例如 Authorization: Bearer your-token。'
                              : 'stdio 连接不会发送请求头；切换为 HTTP 后才会使用。'}
                          </small>
                        </label>
                        <label>
                          <span>环境变量 Env（每行 KEY=VALUE）</span>
                          <textarea
                            data-testid="mcp-env"
                            rows={2}
                            value={mcpForm.envText}
                            placeholder="GITHUB_TOKEN=your-token"
                            onChange={(event) =>
                              setMcpForm({ ...mcpForm, envText: event.target.value })
                            }
                          />
                          <small className="ao-eco-form-help">
                            每行一条，等号后填写值，例如 GITHUB_TOKEN=your-token。
                          </small>
                        </label>
                      </div>
                    </div>
                  </div>
                  {mcpFormError ? (
                    <p className="ao-eco-form-error" role="alert" data-testid="mcp-form-error">
                      {mcpFormError}
                    </p>
                  ) : null}
                  <div className="ao-eco-form-actions">
                    <button
                      type="submit"
                      className="ao-eco-button is-primary"
                      data-testid="mcp-submit"
                      disabled={Boolean(busy['mcp:form'])}
                      aria-busy={busy['mcp:form'] || undefined}
                    >
                      {busy['mcp:form'] ? '创建中…' : mcpFormError ? '重试创建' : '创建 MCP 服务器'}
                    </button>
                    <button
                      type="button"
                      className="ao-eco-button"
                      data-testid="mcp-cancel"
                      disabled={Boolean(busy['mcp:form'])}
                      onClick={() => {
                        setMcpFormOpen(false);
                        setMcpFormError('');
                      }}
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : null}

              {catalog.mcpServers.length ? (
                <div className="ao-eco-cards">
                  {catalog.mcpServers.map((server) => {
                    const itemBusy = Boolean(busy[`mcp:${server.id}`]);
                    const confirming = confirmDeleteId === `mcp:${server.id}`;
                    const deleting = confirming && itemBusy;
                    const secretKeys = mcpSecretKeys(server);
                    return (
                      <article
                        key={server.id}
                        className={`ao-eco-card${server.enabled === false ? ' is-disabled' : ''}`}
                        data-testid={`mcp-card-${server.id}`}
                      >
                        <div className="ao-eco-card-head">
                          <div className="ao-eco-card-title">
                            <strong>{server.name}</strong>
                            <span>{server.description || server.id}</span>
                          </div>
                          <div className="ao-eco-badges">
                            <span className="ao-eco-badge ao-eco-badge--muted">
                              {server.transport === 'stdio' ? 'stdio' : 'HTTP'}
                            </span>
                            <span
                              className={`ao-eco-badge${
                                server.enabled === false
                                  ? ' ao-eco-badge--muted'
                                  : ' ao-eco-badge--ok'
                              }`}
                            >
                              {server.enabled === false ? '已停用' : '已启用'}
                            </span>
                            {server.effective ? (
                              <span className="ao-eco-badge ao-eco-badge--accent">工作区生效</span>
                            ) : null}
                          </div>
                        </div>
                        <code className="ao-eco-code">{mcpTransportSummary(server)}</code>
                        <div className="ao-eco-meta-row">
                          <span>
                            作用域{' '}
                            {server.scope === 'workspace' ? `工作区 ${server.workspaceId}` : '全局'}
                          </span>
                          <span>
                            {server.hasSecrets
                              ? `密钥已配置：${secretKeys.join(', ')}（***）`
                              : '无密钥配置'}
                          </span>
                        </div>
                        <div className="ao-eco-card-actions">
                          <button
                            type="button"
                            className="ao-eco-button"
                            data-testid={`mcp-toggle-${server.id}`}
                            disabled={itemBusy}
                            onClick={() => {
                              void toggleMcp(server);
                            }}
                          >
                            {server.enabled === false ? '启用' : '停用'}
                          </button>
                          {confirming ? (
                            <>
                              <button
                                type="button"
                                className="ao-eco-button is-danger"
                                data-testid={`mcp-confirm-delete-${server.id}`}
                                disabled={itemBusy}
                                onClick={() => {
                                  void deleteMcp(server);
                                }}
                              >
                                {deleting ? '删除中…' : '确认删除 MCP 服务器'}
                              </button>
                              <button
                                type="button"
                                className="ao-eco-button"
                                disabled={itemBusy}
                                onClick={() => setConfirmDeleteId('')}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="ao-eco-button is-ghost-danger"
                              data-testid={`mcp-delete-${server.id}`}
                              disabled={itemBusy}
                              onClick={() => setConfirmDeleteId(`mcp:${server.id}`)}
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="ao-eco-empty" data-testid="mcp-empty">
                  <span aria-hidden="true">🔌</span>
                  <p>还没有 MCP 服务器。点击「新增 MCP」连接外部工具服务。</p>
                </div>
              )}
            </section>
          ) : null}

          {tab === 'agents' ? (
            <section className="ao-eco-panel" aria-label="Agent 能力目录">
              <div className="ao-eco-section-head">
                <div>
                  <h3>本机 Agent 能力目录</h3>
                  <p>
                    探测本机已装 Agent；结构化流式优先、终端兜底；不返回密钥或明文凭据
                    {agentCatalog.generatedAt
                      ? ` · 生成于 ${formatDateTime(agentCatalog.generatedAt)}`
                      : ''}
                  </p>
                </div>
              </div>
              {agentCatalog.agents.length ? (
                <div className="ao-eco-cards">
                  {agentCatalog.agents.map((agent) => {
                    const adapter = agent.adapter || {};
                    const rawCapabilities = (agent.capabilities || {}) as Record<string, unknown>;
                    const modes = Array.isArray(rawCapabilities.permissionModes)
                      ? rawCapabilities.permissionModes.filter(
                          (item): item is string => typeof item === 'string'
                        )
                      : [];
                    return (
                      <article
                        className={`ao-eco-card${agent.available ? '' : ' is-disabled'}`}
                        key={agent.id}
                        data-testid={`agent-card-${agent.id}`}
                      >
                        <div className="ao-eco-card-head">
                          <div className="ao-eco-card-title">
                            <strong>{agent.name}</strong>
                            <span>
                              {agent.id} · {agent.version || '未检测到版本'}
                            </span>
                          </div>
                          <span
                            className={`ao-eco-badge${
                              agent.available ? ' ao-eco-badge--ok' : ' ao-eco-badge--muted'
                            }`}
                          >
                            {agent.available ? '可用' : agent.found ? '不可用' : '未安装'}
                          </span>
                        </div>
                        {!agent.available && agent.reason ? (
                          <p className="ao-eco-card-desc">{agent.reason}</p>
                        ) : null}
                        <div className="ao-eco-tags">
                          <span className="ao-eco-tag">
                            {adapter.structured
                              ? `结构化 ${adapter.streamFormat || ''}`.trim()
                              : '终端兜底'}
                          </span>
                          {adapter.resume ? <span className="ao-eco-tag">支持 resume</span> : null}
                          {adapter.terminalFallback ? (
                            <span className="ao-eco-tag">终端回退</span>
                          ) : null}
                          {agent.supportsModel ? (
                            <span className="ao-eco-tag">模型可选</span>
                          ) : null}
                          {agent.supportsEffort ? (
                            <span className="ao-eco-tag">effort 可选</span>
                          ) : null}
                        </div>
                        {Array.isArray(agent.supportedEfforts) && agent.supportedEfforts.length ? (
                          <div className="ao-eco-meta-row">
                            <span>Effort：{agent.supportedEfforts.join(' / ')}</span>
                          </div>
                        ) : null}
                        {modes.length ? (
                          <div className="ao-eco-meta-row">
                            <span>权限模式：{modes.join(' / ')}</span>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="ao-eco-empty" data-testid="agents-empty">
                  <span aria-hidden="true">🤖</span>
                  <p>没有检测到本机 Agent。</p>
                </div>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
