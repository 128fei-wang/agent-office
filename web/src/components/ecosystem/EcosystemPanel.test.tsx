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
});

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
});
