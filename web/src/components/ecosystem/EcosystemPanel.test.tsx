import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentCatalogResponse,
  Automation,
  AutomationRun,
  ExtensionCatalogResponse
} from '../../api/types';
import { EcosystemPanel } from './EcosystemPanel';

const apiMocks = vi.hoisted(() => ({
  listAutomations: vi.fn(),
  createAutomation: vi.fn(),
  updateAutomation: vi.fn(),
  deleteAutomation: vi.fn(),
  runAutomation: vi.fn(),
  rotateAutomationWebhook: vi.fn(),
  listAutomationRuns: vi.fn(),
  getExtensionCatalog: vi.fn(),
  installBuiltinSkill: vi.fn(),
  createMcpServer: vi.fn(),
  updateMcpServer: vi.fn(),
  deleteMcpServer: vi.fn(),
  getMcpRuntime: vi.fn(),
  getMcpRuntimeStatus: vi.fn(),
  mcpRuntimeAction: vi.fn(),
  getMcpLogs: vi.fn(),
  testMcpServer: vi.fn(),
  listLocalPlugins: vi.fn(),
  installLocalPlugin: vi.fn(),
  setLocalPluginEnabled: vi.fn(),
  uninstallLocalPlugin: vi.fn(),
  getCompetitorRadar: vi.fn(),
  refreshCompetitorRadar: vi.fn(),
  getCompetitorRadarReport: vi.fn(),
  getAgentCatalog: vi.fn()
}));

vi.mock('../../api/client', () => ({ api: apiMocks }));

const automation: Automation = {
  id: 'auto-1',
  name: '夜间回归',
  description: '每晚触发回归',
  enabled: true,
  trigger: { type: 'webhook', webhookConfigured: true, webhookPath: '/automations/webhook' },
  action: { type: 'create_run', workspaceId: 'ws-1' },
  triggerCount: 2,
  lastTriggeredAt: '2026-12-17T06:00:00Z'
};

const intervalAutomation: Automation = {
  id: 'auto-2',
  name: '定时发布',
  description: '每小时检查一次',
  enabled: true,
  trigger: { type: 'interval', everySeconds: 3600 },
  action: { type: 'start_workflow', workflowId: 'wf-1', payload: { branch: 'dev' } },
  triggerCount: 0
};

const run: AutomationRun = {
  id: 'arun-1',
  automationId: 'auto-1',
  automationName: '夜间回归',
  trigger: 'webhook',
  status: 'ok',
  actionType: 'create_run',
  createdAt: '2026-12-17T06:00:00Z'
};

const catalog: ExtensionCatalogResponse = {
  builtinSkills: [
    {
      id: 'agent-office-orchestration',
      name: 'Agent Office 编排指南',
      version: '1.0.0',
      description: '编排 Worker',
      installed: false
    }
  ],
  installedSkills: [{ id: 'demo-skill', name: 'demo-skill', source: 'global' }],
  plugins: [{ name: 'side-chat@local', version: '0.1.0', enabled: true }],
  mcpServers: [
    {
      id: 'mcp-1',
      name: 'github',
      transport: 'http',
      url: 'https://mcp.example.test/mcp',
      scope: 'global',
      enabled: true,
      hasSecrets: true,
      headers: { Authorization: '***' }
    }
  ]
};

const agentCatalog: AgentCatalogResponse = {
  ok: true,
  agents: [
    {
      id: 'claude',
      name: 'Claude Code',
      found: true,
      available: true,
      version: '2.1.351',
      supportsModel: true,
      supportsEffort: true,
      supportedEfforts: ['low', 'high'],
      capabilities: { permissionModes: ['supervised', 'auto'] },
      adapter: {
        structured: true,
        streamFormat: 'stream-json',
        resume: true,
        terminalFallback: true
      }
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      found: false,
      available: false,
      reason: 'binary not found',
      adapter: { structured: false, terminalFallback: true }
    }
  ],
  knownCount: 2,
  availableCount: 1,
  generatedAt: '2026-12-17T06:00:00Z'
};

function renderPanel(onClose = vi.fn()) {
  return {
    ...render(
      <EcosystemPanel open onClose={onClose} workspaces={[{ id: 'ws-1', name: '工作区一' }]} />
    ),
    onClose
  };
}

beforeEach(() => {
  apiMocks.listAutomations.mockResolvedValue({ automations: [automation], count: 1 });
  apiMocks.listAutomationRuns.mockResolvedValue({ runs: [run], total: 1 });
  apiMocks.getExtensionCatalog.mockResolvedValue(catalog);
  apiMocks.getAgentCatalog.mockResolvedValue(agentCatalog);
  apiMocks.createAutomation.mockResolvedValue({
    automation: {
      ...automation,
      id: 'auto-new',
      name: '新自动化',
      trigger: { type: 'webhook', webhookConfigured: true }
    },
    webhookUrl: '/automations/webhook/token-new'
  });
  apiMocks.updateAutomation.mockResolvedValue({ automation: { ...automation, enabled: false } });
  apiMocks.deleteAutomation.mockResolvedValue({ ok: true, removed: true });
  apiMocks.runAutomation.mockResolvedValue({ ok: true });
  apiMocks.rotateAutomationWebhook.mockResolvedValue({
    automation,
    webhookUrl: '/automations/webhook/rotated'
  });
  apiMocks.installBuiltinSkill.mockResolvedValue({ ok: true });
  apiMocks.createMcpServer.mockResolvedValue({
    server: {
      id: 'mcp-new',
      name: 'local',
      transport: 'http',
      url: 'https://mcp.example.test/new',
      scope: 'global',
      enabled: true,
      hasSecrets: true,
      headers: { Authorization: '***' },
      env: { TOKEN: '***' }
    }
  });
  apiMocks.updateMcpServer.mockResolvedValue({ server: { ...catalog.mcpServers[0] } });
  apiMocks.deleteMcpServer.mockResolvedValue({ ok: true, removed: true });
  apiMocks.getMcpRuntime.mockResolvedValue({ servers: [], count: 0 });
  apiMocks.listLocalPlugins.mockResolvedValue({ plugins: [], count: 0 });
  apiMocks.getMcpRuntimeStatus.mockResolvedValue({
    status: { serverId: 'mcp-1', status: 'unknown', transport: 'stdio' }
  });
  apiMocks.mcpRuntimeAction.mockResolvedValue({
    ok: true,
    action: 'start',
    status: {
      serverId: 'mcp-1',
      status: 'running',
      processAlive: true,
      pid: 4321,
      transport: 'stdio'
    }
  });
  apiMocks.getMcpLogs.mockResolvedValue({
    logs: { lines: [], text: '', count: 0, truncated: false }
  });
  apiMocks.testMcpServer.mockResolvedValue({
    health: { healthy: true, ok: true, transport: 'http', statusCode: 200 }
  });
  apiMocks.installLocalPlugin.mockResolvedValue({ ok: true, idempotent: false, plugin: {} });
  apiMocks.setLocalPluginEnabled.mockResolvedValue({ plugin: {} });
  apiMocks.uninstallLocalPlugin.mockResolvedValue({ ok: true, removed: true });
  apiMocks.getCompetitorRadar.mockResolvedValue({ radar: emptyRadar });
  apiMocks.refreshCompetitorRadar.mockResolvedValue({
    report: { ...radarReport, markdown: '# 竞品观察雷达日报 · 2026-12-19' },
    radar: emptyRadar
  });
  apiMocks.getCompetitorRadarReport.mockResolvedValue({ report: radarReport });
});

const emptyRadar = {
  competitors: [],
  capabilities: [],
  matrix: [],
  reports: [],
  latestReport: null
};

const radarReport = {
  id: 'radar-2026-12-19',
  date: '2026-12-19',
  trigger: 'manual',
  generatedAt: '2026-12-19T10:00:00Z',
  summary: {
    competitors: 1,
    newReleases: 1,
    newCommits: 1,
    newIssues: 0,
    matrixChanges: 1,
    errors: 0
  },
  matrixBaseline: false,
  runId: 'run-radar-1',
  runError: '',
  errors: [],
  markdown: [
    '# 竞品观察雷达日报 · 2026-12-19',
    '',
    '## 每日动态',
    '- 新 Release：[v1.2](https://github.com/stablyai/orca/releases/tag/v1.2)',
    '- 新提交：https://github.com/stablyai/orca/commit/abc0002',
    '',
    '## 能力矩阵变更',
    '- Cline · MCP / 插件生态：未知 → 部分支持（[证据](https://github.com/cline/cline)）'
  ].join('\n')
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('EcosystemPanel', () => {
  it('loads and operates automations', async () => {
    const { onClose } = renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    const stats = screen.getByTestId('ecosystem-panel').textContent || '';
    expect(stats).toMatch(/自动化\s*1/);
    expect(screen.getByTestId('automation-runs').textContent).toContain('夜间回归');

    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-toggle-auto-1'));
    });
    await waitFor(() =>
      expect(apiMocks.updateAutomation).toHaveBeenCalledWith('auto-1', { enabled: false })
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-run-auto-1'));
    });
    await waitFor(() => expect(apiMocks.runAutomation).toHaveBeenCalledWith('auto-1'));
    await waitFor(() =>
      expect(screen.getByTestId('ecosystem-notice').textContent).toContain('已触发')
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-rotate-auto-1'));
    });
    await waitFor(() => expect(apiMocks.rotateAutomationWebhook).toHaveBeenCalledWith('auto-1'));
    await waitFor(() =>
      expect(screen.getByTestId('automation-webhook-auto-1').textContent).toContain(
        '/automations/webhook/rotated'
      )
    );

    fireEvent.click(screen.getByTestId('automation-delete-auto-1'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-confirm-delete-auto-1'));
    });
    await waitFor(() => expect(apiMocks.deleteAutomation).toHaveBeenCalledWith('auto-1'));

    fireEvent.click(screen.getByTestId('ecosystem-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('creates a webhook automation and displays the one-time URL', async () => {
    const createdAutomation: Automation = {
      ...automation,
      id: 'auto-new',
      name: '新自动化',
      trigger: { type: 'webhook', webhookConfigured: true }
    };
    apiMocks.listAutomations
      .mockResolvedValueOnce({ automations: [], count: 0 })
      .mockResolvedValue({ automations: [createdAutomation], count: 1 });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-empty')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-new-automation'));
    fireEvent.change(screen.getByTestId('automation-name'), { target: { value: '新自动化' } });
    fireEvent.change(screen.getByTestId('automation-trigger-type'), {
      target: { value: 'webhook' }
    });
    fireEvent.change(screen.getByTestId('automation-action-type'), {
      target: { value: 'start_workflow' }
    });
    fireEvent.change(screen.getByTestId('automation-workflow-id'), { target: { value: 'wf-1' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-submit'));
    });
    await waitFor(() => expect(apiMocks.createAutomation).toHaveBeenCalledTimes(1));
    expect(apiMocks.createAutomation.mock.calls[0][0]).toMatchObject({
      name: '新自动化',
      trigger: { type: 'webhook' },
      action: { type: 'start_workflow', workflowId: 'wf-1' }
    });
    await waitFor(() =>
      expect(screen.getByTestId('automation-webhook-auto-new').textContent).toContain(
        '/automations/webhook/token-new'
      )
    );
    await waitFor(() =>
      expect(screen.getByTestId('ecosystem-notice').textContent).toContain('已创建自动化')
    );
  });

  it('edits an automation with prefilled fields and submits a PATCH without re-showing the URL', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('automation-edit-auto-1'));
    expect(screen.getByTestId('automation-name')).toHaveValue('夜间回归');
    expect(screen.getByTestId('automation-description')).toHaveValue('每晚触发回归');
    expect(screen.getByTestId('automation-trigger-type')).toHaveValue('webhook');
    expect(screen.getByTestId('automation-action-type')).toHaveValue('create_run');
    expect(screen.getByTestId('automation-workspace')).toHaveValue('ws-1');

    apiMocks.updateAutomation.mockResolvedValueOnce({
      automation: {
        ...automation,
        name: '夜间回归 v2',
        trigger: { type: 'interval', everySeconds: 3600 },
        action: { type: 'start_workflow', workflowId: 'wf-2' }
      },
      webhookUrl: '/automations/webhook/should-not-show'
    });
    fireEvent.change(screen.getByTestId('automation-name'), {
      target: { value: '夜间回归 v2' }
    });
    fireEvent.change(screen.getByTestId('automation-trigger-type'), {
      target: { value: 'interval' }
    });
    fireEvent.change(screen.getByTestId('automation-every-seconds'), {
      target: { value: '3600' }
    });
    fireEvent.change(screen.getByTestId('automation-action-type'), {
      target: { value: 'start_workflow' }
    });
    fireEvent.change(screen.getByTestId('automation-workflow-id'), {
      target: { value: 'wf-2' }
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-submit'));
    });
    await waitFor(() =>
      expect(apiMocks.updateAutomation).toHaveBeenCalledWith('auto-1', {
        name: '夜间回归 v2',
        description: '每晚触发回归',
        trigger: { type: 'interval', everySeconds: 3600 },
        action: { type: 'start_workflow', workflowId: 'wf-2' }
      })
    );
    expect(apiMocks.createAutomation).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('ecosystem-notice').textContent).toContain('已更新自动化')
    );
    expect(apiMocks.listAutomations).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('automation-webhook-auto-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-form')).not.toBeInTheDocument();
  });

  it('prefills both trigger/action shapes, supports cancel, and defaults new create_run to the first workspace', async () => {
    apiMocks.listAutomations.mockResolvedValue({
      automations: [automation, intervalAutomation],
      count: 2
    });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-2')).toBeTruthy());
    fireEvent.click(screen.getByTestId('automation-edit-auto-2'));
    expect(screen.getByTestId('automation-trigger-type')).toHaveValue('interval');
    expect(screen.getByTestId('automation-every-seconds')).toHaveValue(3600);
    expect(screen.getByTestId('automation-action-type')).toHaveValue('start_workflow');
    expect(screen.getByTestId('automation-workflow-id')).toHaveValue('wf-1');
    fireEvent.change(screen.getByTestId('automation-action-type'), {
      target: { value: 'create_run' }
    });
    expect(screen.getByTestId('automation-workspace')).toHaveValue('ws-1');
    fireEvent.change(screen.getByTestId('automation-name'), { target: { value: '未保存' } });
    fireEvent.click(screen.getByTestId('automation-cancel'));
    expect(screen.queryByTestId('automation-form')).not.toBeInTheDocument();
    expect(apiMocks.updateAutomation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('automation-edit-auto-1'));
    expect(screen.getByTestId('automation-trigger-type')).toHaveValue('webhook');
    expect(screen.getByTestId('automation-action-type')).toHaveValue('create_run');
    fireEvent.click(screen.getByTestId('automation-cancel'));

    fireEvent.click(screen.getByTestId('ecosystem-new-automation'));
    expect(screen.getByTestId('automation-name')).toHaveValue('');
    expect(screen.getByTestId('automation-workspace')).toHaveValue('ws-1');
  });

  it('shows Chinese name and action validation errors while editing', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('automation-edit-auto-1'));
    fireEvent.change(screen.getByTestId('automation-name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('automation-submit'));
    expect(screen.getByTestId('automation-form-error')).toHaveTextContent('请填写自动化名称');
    expect(apiMocks.updateAutomation).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('automation-name'), { target: { value: '夜间回归' } });
    fireEvent.change(screen.getByTestId('automation-action-type'), {
      target: { value: 'start_workflow' }
    });
    fireEvent.click(screen.getByTestId('automation-submit'));
    expect(screen.getByTestId('automation-form-error')).toHaveTextContent(
      '请填写要启动的工作流编号'
    );
    expect(apiMocks.updateAutomation).not.toHaveBeenCalled();
  });

  it('shows validation errors in the automation form', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-new-automation'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('automation-submit'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('automation-form-error').textContent).toContain('名称')
    );
    expect(apiMocks.createAutomation).not.toHaveBeenCalled();
  });

  it('installs a skill, lists skills/plugins and manages MCP servers', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-extensions'));
    await waitFor(() =>
      expect(screen.getByTestId('builtin-skill-agent-office-orchestration')).toBeTruthy()
    );
    expect(screen.getByTestId('ecosystem-panel').textContent).toContain('demo-skill');
    expect(screen.getByTestId('ecosystem-panel').textContent).toContain('side-chat@local');

    await act(async () => {
      fireEvent.click(screen.getByTestId('skill-install-agent-office-orchestration'));
    });
    await waitFor(() =>
      expect(apiMocks.installBuiltinSkill).toHaveBeenCalledWith('agent-office-orchestration')
    );

    const mcpCard = screen.getByTestId('mcp-card-mcp-1');
    expect(mcpCard.textContent).toContain('https://mcp.example.test/mcp');
    expect(mcpCard.textContent).toContain('Authorization');
    expect(mcpCard.textContent).not.toContain('Bearer');

    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-toggle-mcp-1'));
    });
    await waitFor(() =>
      expect(apiMocks.updateMcpServer).toHaveBeenCalledWith('mcp-1', { enabled: false })
    );

    fireEvent.click(screen.getByTestId('ecosystem-new-mcp'));
    fireEvent.change(screen.getByTestId('mcp-name'), { target: { value: 'local' } });
    fireEvent.change(screen.getByTestId('mcp-url'), {
      target: { value: 'https://mcp.example.test/new' }
    });
    fireEvent.change(screen.getByTestId('mcp-headers'), {
      target: { value: 'Authorization: Bearer secret-123' }
    });
    fireEvent.change(screen.getByTestId('mcp-env'), { target: { value: 'TOKEN=secret-456' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-submit'));
    });
    await waitFor(() => expect(apiMocks.createMcpServer).toHaveBeenCalledTimes(1));
    expect(apiMocks.createMcpServer.mock.calls[0][0]).toMatchObject({
      name: 'local',
      transport: 'http',
      url: 'https://mcp.example.test/new',
      headers: { Authorization: 'Bearer secret-123' },
      env: { TOKEN: 'secret-456' }
    });
    await waitFor(() =>
      expect(screen.getByTestId('ecosystem-notice').textContent).toContain('已创建 MCP')
    );

    fireEvent.click(screen.getByTestId('mcp-delete-mcp-1'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-confirm-delete-mcp-1'));
    });
    await waitFor(() => expect(apiMocks.deleteMcpServer).toHaveBeenCalledWith('mcp-1'));
  });

  it('shows line-numbered MCP parsing errors without echoing entered secrets', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-extensions'));
    fireEvent.click(screen.getByTestId('ecosystem-new-mcp'));
    expect(screen.getByTestId('mcp-advanced-settings')).toBeVisible();
    expect(screen.getByTestId('mcp-headers')).toBeVisible();
    expect(screen.getByTestId('mcp-env')).toBeVisible();
    fireEvent.change(screen.getByTestId('mcp-name'), { target: { value: 'bad-format' } });
    fireEvent.change(screen.getByTestId('mcp-url'), {
      target: { value: 'https://mcp.example.test/mcp' }
    });
    fireEvent.change(screen.getByTestId('mcp-headers'), {
      target: { value: 'Authorization: Bearer super-secret-value\nbroken-header' }
    });
    fireEvent.click(screen.getByTestId('mcp-submit'));
    const error = screen.getByTestId('mcp-form-error');
    expect(error).toHaveTextContent('第 2 行格式不正确');
    expect(error).toHaveTextContent('Headers 每行请填写 Name: Value');
    expect(error.textContent).not.toContain('super-secret-value');
    expect(error.textContent).not.toContain('broken-header');
    expect(apiMocks.createMcpServer).not.toHaveBeenCalled();
    expect(screen.getByTestId('mcp-submit')).toHaveTextContent('重试创建');
  });

  it('renders the agent capability catalog', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-agents'));
    await waitFor(() => expect(screen.getByTestId('agent-card-claude')).toBeTruthy());
    const claude = screen.getByTestId('agent-card-claude').textContent || '';
    expect(claude).toContain('可用');
    expect(claude).toContain('stream-json');
    expect(claude).toContain('支持 resume');
    expect(claude).toContain('low / high');
    expect(claude).toContain('supervised / auto');
    const gemini = screen.getByTestId('agent-card-gemini').textContent || '';
    expect(gemini).toContain('未安装');
    expect(gemini).toContain('binary not found');
    expect(gemini).toContain('终端回退');
  });

  it('keeps other tabs usable when one endpoint fails', async () => {
    apiMocks.listAutomations.mockRejectedValue(new Error('automations down'));
    renderPanel();
    await waitFor(() =>
      expect(screen.getByTestId('ecosystem-error').textContent).toContain('automations down')
    );
    expect(screen.getByTestId('automation-empty')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ecosystem-tab-agents'));
    await waitFor(() => expect(screen.getByTestId('agent-card-claude')).toBeTruthy());
  });

  it('starts, tests, logs and stops a stdio MCP server', async () => {
    const stdioServer = {
      id: 'mcp-stdio',
      name: 'local-stdio',
      transport: 'stdio',
      command: 'python3',
      args: ['-u', 'server.py'],
      scope: 'global',
      enabled: true,
      hasSecrets: false
    };
    apiMocks.getExtensionCatalog.mockResolvedValue({ ...catalog, mcpServers: [stdioServer] });
    const unknownStatus = {
      serverId: 'mcp-stdio',
      name: 'local-stdio',
      transport: 'stdio',
      status: 'unknown'
    };
    const runningStatus = { ...unknownStatus, status: 'running', pid: 4321, processAlive: true };
    const stoppedStatus = { ...unknownStatus, status: 'stopped' };
    apiMocks.getMcpRuntime.mockResolvedValue({ servers: [unknownStatus], count: 1 });
    apiMocks.mcpRuntimeAction
      .mockResolvedValueOnce({ ok: true, action: 'start', status: runningStatus })
      .mockResolvedValueOnce({ ok: true, action: 'stop', status: stoppedStatus });
    apiMocks.testMcpServer.mockResolvedValue({
      health: { healthy: true, ok: true, transport: 'stdio', serverId: 'mcp-stdio' }
    });
    apiMocks.getMcpLogs.mockResolvedValue({
      logs: {
        lines: ['MCP_READY_MARKER', 'TOKEN=***'],
        text: 'MCP_READY_MARKER\nTOKEN=***',
        count: 2,
        truncated: false
      }
    });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-extensions'));
    await waitFor(() => expect(screen.getByTestId('mcp-card-mcp-stdio')).toBeTruthy());
    expect(screen.getByTestId('mcp-runtime-mcp-stdio').textContent).toContain('未启动');
    expect((screen.getByTestId('mcp-start-mcp-stdio') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-start-mcp-stdio'));
    });
    await waitFor(() =>
      expect(apiMocks.mcpRuntimeAction).toHaveBeenCalledWith('mcp-stdio', 'start')
    );
    await waitFor(() =>
      expect(screen.getByTestId('mcp-runtime-mcp-stdio').textContent).toContain('运行中')
    );
    expect(screen.getByTestId('mcp-runtime-mcp-stdio').textContent).toContain('PID 4321');
    expect(screen.getByTestId('mcp-stop-mcp-stdio')).toBeTruthy();
    expect((screen.getByTestId('mcp-toggle-mcp-stdio') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('mcp-delete-mcp-stdio') as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-test-mcp-stdio'));
    });
    await waitFor(() => expect(apiMocks.testMcpServer).toHaveBeenCalledWith('mcp-stdio'));
    await waitFor(() =>
      expect(screen.getByTestId('mcp-health-mcp-stdio').textContent).toContain('进程运行正常')
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-logs-toggle-mcp-stdio'));
    });
    await waitFor(() => expect(apiMocks.getMcpLogs).toHaveBeenCalledWith('mcp-stdio', 80));
    await waitFor(() =>
      expect(screen.getByTestId('mcp-logs-mcp-stdio').textContent).toContain('MCP_READY_MARKER')
    );
    expect(screen.getByTestId('mcp-logs-mcp-stdio').textContent).toContain('密钥已脱敏');

    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-stop-mcp-stdio'));
    });
    await waitFor(() =>
      expect(apiMocks.mcpRuntimeAction).toHaveBeenCalledWith('mcp-stdio', 'stop')
    );
    await waitFor(() =>
      expect(screen.getByTestId('mcp-runtime-mcp-stdio').textContent).toContain('已停止')
    );
    expect((screen.getByTestId('mcp-start-mcp-stdio') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('mcp-delete-mcp-stdio') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a Chinese error and refreshes status when MCP start fails', async () => {
    const stdioServer = {
      id: 'mcp-stdio',
      name: 'local-stdio',
      transport: 'stdio',
      command: 'missing-binary',
      args: [],
      scope: 'global',
      enabled: true,
      hasSecrets: false
    };
    apiMocks.getExtensionCatalog.mockResolvedValue({ ...catalog, mcpServers: [stdioServer] });
    apiMocks.getMcpRuntime.mockResolvedValue({
      servers: [{ serverId: 'mcp-stdio', status: 'unknown', transport: 'stdio' }],
      count: 1
    });
    apiMocks.mcpRuntimeAction.mockRejectedValue(
      Object.assign(new Error('failed to start MCP server: ENOENT'), {
        code: 'spawn_failed',
        status: 500
      })
    );
    apiMocks.getMcpRuntimeStatus.mockResolvedValue({
      status: {
        serverId: 'mcp-stdio',
        status: 'failed',
        transport: 'stdio',
        error: 'ENOENT'
      }
    });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-extensions'));
    await waitFor(() => expect(screen.getByTestId('mcp-start-mcp-stdio')).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTestId('mcp-start-mcp-stdio'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('ecosystem-error').textContent).toContain('无法启动 MCP 服务器')
    );
    await waitFor(() => expect(apiMocks.getMcpRuntimeStatus).toHaveBeenCalledWith('mcp-stdio'));
    await waitFor(() =>
      expect(screen.getByTestId('mcp-runtime-mcp-stdio').textContent).toContain('启动失败')
    );
  });

  it('installs, toggles and uninstalls local plugins with confirmation', async () => {
    const installedPlugin = {
      id: 'demo-plugin',
      name: 'Demo Plugin',
      version: '1.0.0',
      description: '本地演示插件',
      entry: 'main.py',
      skills: ['skills/demo.md'],
      permissions: ['filesystem:read', 'network:loopback'],
      enabled: true,
      status: 'installed',
      sourceKind: 'directory'
    };
    const disabledPlugin = { ...installedPlugin, enabled: false };
    apiMocks.listLocalPlugins
      .mockResolvedValueOnce({ plugins: [], count: 0 })
      .mockResolvedValueOnce({ plugins: [installedPlugin], count: 1 })
      .mockResolvedValueOnce({ plugins: [disabledPlugin], count: 1 })
      .mockResolvedValueOnce({ plugins: [], count: 0 });
    apiMocks.installLocalPlugin.mockResolvedValue({
      ok: true,
      idempotent: false,
      plugin: installedPlugin
    });
    apiMocks.setLocalPluginEnabled.mockResolvedValue({ plugin: disabledPlugin });
    apiMocks.uninstallLocalPlugin.mockResolvedValue({ ok: true, removed: true });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-extensions'));
    await waitFor(() => expect(screen.getByTestId('plugin-empty')).toBeTruthy());

    fireEvent.click(screen.getByTestId('plugin-install-submit'));
    expect(screen.getByTestId('plugin-form-error').textContent).toContain('请填写本机插件目录');
    expect(apiMocks.installLocalPlugin).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('plugin-path'), {
      target: { value: '/tmp/demo-plugin' }
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('plugin-install-submit'));
    });
    await waitFor(() =>
      expect(apiMocks.installLocalPlugin).toHaveBeenCalledWith('/tmp/demo-plugin')
    );
    await waitFor(() => expect(screen.getByTestId('plugin-card-demo-plugin')).toBeTruthy());
    const card = screen.getByTestId('plugin-card-demo-plugin').textContent || '';
    expect(card).toContain('Demo Plugin');
    expect(card).toContain('本地演示插件');
    expect(card).toContain('main.py');
    expect(card).toContain('filesystem:read');
    expect(card).toContain('skills/demo.md');
    expect(screen.getByTestId('ecosystem-notice').textContent).toContain('已安装插件');

    await act(async () => {
      fireEvent.click(screen.getByTestId('plugin-toggle-demo-plugin'));
    });
    await waitFor(() =>
      expect(apiMocks.setLocalPluginEnabled).toHaveBeenCalledWith('demo-plugin', false)
    );
    await waitFor(() =>
      expect(screen.getByTestId('plugin-card-demo-plugin').textContent).toContain('已停用')
    );

    fireEvent.click(screen.getByTestId('plugin-uninstall-demo-plugin'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('plugin-confirm-uninstall-demo-plugin'));
    });
    await waitFor(() => expect(apiMocks.uninstallLocalPlugin).toHaveBeenCalledWith('demo-plugin'));
    await waitFor(() => expect(screen.getByTestId('plugin-empty')).toBeTruthy());
  });

  it('shows Chinese plugin install errors', async () => {
    apiMocks.installLocalPlugin.mockRejectedValue(
      Object.assign(new Error('manifest missing'), {
        code: 'manifest_missing',
        status: 400
      })
    );
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('automation-card-auto-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-extensions'));
    fireEvent.change(screen.getByTestId('plugin-path'), {
      target: { value: '/tmp/not-a-plugin' }
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('plugin-install-submit'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('plugin-form-error').textContent).toContain(
        '缺少 agent-office-plugin.json'
      )
    );
  });

  it('renders the competitor radar report with links, matrix and run id', async () => {
    const radarState = {
      competitors: [{ id: 'orca', name: 'Orca', repo: 'stablyai/orca', priority: true }],
      capabilities: [{ id: 'parallel_agents', name: '并行 Agent / Worker' }],
      matrix: [
        {
          competitorId: 'orca',
          competitorName: 'Orca',
          repo: 'stablyai/orca',
          capabilityId: 'parallel_agents',
          capabilityName: '并行 Agent / Worker',
          status: 'yes',
          statusLabel: '支持',
          evidence: 'https://github.com/stablyai/orca'
        }
      ],
      reports: [
        {
          id: 'radar-2026-12-19',
          date: '2026-12-19',
          summary: radarReport.summary,
          runId: 'run-radar-1'
        }
      ],
      latestReport: radarReport,
      lastSnapshotDate: '2026-12-19'
    };
    apiMocks.getCompetitorRadar.mockResolvedValue({ radar: radarState });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('ecosystem-tab-radar')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-radar'));
    await waitFor(() => expect(screen.getByTestId('radar-latest-report')).toBeTruthy());
    expect(screen.getByTestId('radar-run-id').textContent).toContain('run-radar-1');
    expect(screen.getByTestId('radar-meta').textContent).toContain('竞品 1 家');
    const markdown = screen.getByTestId('radar-report-markdown');
    const releaseLink = markdown.querySelector(
      'a[href="https://github.com/stablyai/orca/releases/tag/v1.2"]'
    );
    expect(releaseLink?.textContent).toBe('v1.2');
    const commitLink = markdown.querySelector(
      'a[href="https://github.com/stablyai/orca/commit/abc0002"]'
    );
    expect(commitLink).toBeTruthy();
    const evidenceLink = markdown.querySelector('a[href="https://github.com/cline/cline"]');
    expect(evidenceLink?.textContent).toBe('证据');
    expect(markdown.textContent).toContain('竞品观察雷达日报 · 2026-12-19');
    expect(markdown.textContent).toContain('Cline · MCP / 插件生态：未知 → 部分支持');
    const matrixCard = screen.getByTestId('radar-matrix-orca');
    expect(matrixCard.textContent).toContain('并行 Agent / Worker');
    expect(matrixCard.textContent).toContain('支持');
    expect(matrixCard.querySelector('a[href="https://github.com/stablyai/orca"]')).toBeTruthy();
    expect(screen.getByTestId('radar-history-radar-2026-12-19')).toBeTruthy();
  });

  it('generates a radar report, shows Chinese errors, and opens history reports', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('ecosystem-tab-radar')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ecosystem-tab-radar'));
    await waitFor(() => expect(screen.getByTestId('radar-empty')).toBeTruthy());
    apiMocks.refreshCompetitorRadar.mockRejectedValueOnce(
      Object.assign(new Error('rate limited'), { code: 'rate_limited', status: 502 })
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('radar-refresh'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('radar-error').textContent).toContain('GitHub API 触发限流')
    );
    expect((screen.getByTestId('radar-refresh') as HTMLButtonElement).disabled).toBe(false);

    const olderReport = {
      ...radarReport,
      id: 'radar-2026-12-18',
      date: '2026-12-18',
      runId: 'run-radar-0',
      markdown: '# 竞品观察雷达日报 · 2026-12-18\n- 首次采集基线'
    };
    const radarState = {
      competitors: [{ id: 'orca', name: 'Orca', repo: 'stablyai/orca', priority: true }],
      capabilities: [],
      matrix: [],
      reports: [
        { id: 'radar-2026-12-19', date: '2026-12-19', summary: radarReport.summary },
        { id: 'radar-2026-12-18', date: '2026-12-18', summary: olderReport.summary }
      ],
      latestReport: radarReport,
      lastSnapshotDate: '2026-12-19'
    };
    apiMocks.refreshCompetitorRadar.mockResolvedValueOnce({
      report: radarReport,
      radar: radarState
    });
    apiMocks.getCompetitorRadarReport.mockResolvedValueOnce({ report: olderReport });
    await act(async () => {
      fireEvent.click(screen.getByTestId('radar-refresh'));
    });
    await waitFor(() => expect(apiMocks.refreshCompetitorRadar).toHaveBeenCalledWith('ws-1'));
    await waitFor(() => expect(screen.getByTestId('radar-latest-report')).toBeTruthy());
    expect(screen.getByTestId('ecosystem-notice').textContent).toContain('已生成竞品观察雷达日报');
    await act(async () => {
      fireEvent.click(screen.getByTestId('radar-history-radar-2026-12-18'));
    });
    await waitFor(() =>
      expect(apiMocks.getCompetitorRadarReport).toHaveBeenCalledWith('radar-2026-12-18')
    );
    await waitFor(() =>
      expect(screen.getByTestId('radar-report-markdown').textContent).toContain('2026-12-18')
    );
  });
});
