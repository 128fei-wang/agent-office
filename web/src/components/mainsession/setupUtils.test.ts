import { describe, expect, it } from 'vitest';
import type { AgentRuntimeInfo, ProviderInfo } from '../../api/types';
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
  needsBaseUrlConfirmation,
  pickProvider,
  providerStatusTone,
  sanitizeAgentPath,
  validateBaseUrl
} from './setupUtils';

const SECRET = 'TEST_ONLY_SECRET_DO_NOT_RENDER';

function makeProvider(overrides: Record<string, unknown>): ProviderInfo {
  return {
    id: 'anthropic',
    name: 'Claude',
    ...overrides
  } as ProviderInfo;
}

describe('Agent 设置纯函数', () => {
  it('始终整理出 Claude Code 与 Codex CLI 两张卡片，并保留中文可用状态', () => {
    const agents = [
      {
        id: 'claude',
        name: 'Claude Code',
        found: true,
        available: true,
        version: '2.1.0',
        path: '/Users/alice/.local/bin/claude'
      },
      {
        id: 'codex',
        name: 'Codex CLI',
        found: true,
        available: false,
        version: '0.18.0',
        path: '/opt/homebrew/bin/codex',
        reason: 'Login required'
      },
      {
        id: 'gemini',
        name: 'Gemini CLI',
        found: true,
        available: true
      }
    ] as unknown as AgentRuntimeInfo[];

    const result = listSetupAgents(agents);

    expect(result.map((agent) => agent.id)).toEqual(['claude', 'codex']);
    expect(formatAgentStatus(result[0])).toBe('已就绪');
    expect(agentStatusTone(result[0])).toBe('success');
    expect(result[0].path).toBe('~/.local/bin/claude');
    expect(result[0].path).not.toContain('alice');
    expect(result[1].state).toBe('needs_login');
    expect(formatAgentStatus(result[1])).toBe('需要登录');
    expect(agentStatusTone(result[1])).toBe('accent');
    expect(result[1].reason).toContain('尚未登录');
  });

  it('区分六种就绪状态并读取登录/安装命令，不丢失中文原因', () => {
    const cases: Array<{
      state: string;
      label: string;
      found: boolean;
      available: boolean;
      reason: string;
    }> = [
      { state: 'ready', label: '已就绪', found: true, available: true, reason: '' },
      { state: 'not_installed', label: '未安装', found: false, available: false, reason: '' },
      {
        state: 'needs_login',
        label: '需要登录',
        found: true,
        available: false,
        reason: ''
      },
      {
        state: 'version_unusable',
        label: '版本不可用',
        found: true,
        available: false,
        reason: ''
      },
      {
        state: 'permission_denied',
        label: '权限不足',
        found: true,
        available: false,
        reason: ''
      },
      {
        state: 'unknown',
        label: '未知',
        found: true,
        available: false,
        reason: 'Probe output could not be parsed'
      }
    ];

    for (const item of cases) {
      const [, agent] = listSetupAgents([
        {
          id: 'codex',
          name: 'Codex CLI',
          state: item.state,
          found: item.found,
          available: item.available,
          reason: item.reason,
          login: {
            supported: true,
            commandLabel: '登录命令',
            command: 'codex login --device-auth'
          },
          install: {
            kind: 'homebrew',
            command: 'brew install --cask codex',
            sourceUrl: 'https://example.test/install'
          }
        }
      ]);
      expect(agent.state).toBe(item.state);
      expect(formatAgentStatus(agent)).toBe(item.label);
      expect(agent.reason).toMatch(/[\u4e00-\u9fff]/u);
      expect(agent.loginCommand).toBe('codex login --device-auth');
      expect(agent.installCommand).toBe('brew install --cask codex');
    }

    const [, unknown] = listSetupAgents([
      {
        id: 'codex',
        name: 'Codex CLI',
        state: 'unknown',
        found: true,
        available: false,
        reason: 'Probe output could not be parsed'
      }
    ]);
    expect(unknown.reason).toContain('无法确认');
    expect(unknown.reason).not.toContain('Probe output');
  });

  it('缺少 state 时按旧字段回退为准确状态', () => {
    const [permission, version] = listSetupAgents([
      {
        id: 'claude',
        name: 'Claude Code',
        found: true,
        available: false,
        reason: 'Permission denied (EACCES)'
      },
      {
        id: 'codex',
        name: 'Codex CLI',
        found: true,
        available: false,
        reason: 'Version unsupported'
      }
    ]);
    expect(permission.state).toBe('permission_denied');
    expect(formatAgentStatus(permission)).toBe('权限不足');
    expect(permission.reason).toContain('权限不足');
    expect(version.state).toBe('version_unusable');
    expect(formatAgentStatus(version)).toBe('版本不可用');
    expect(version.reason).toContain('版本不可用');
  });

  it('缺失 Agent 字段时回退到未安装与中文安装引导', () => {
    const result = listSetupAgents([]);

    expect(result).toHaveLength(2);
    expect(result.every((agent) => !agent.found && !agent.available)).toBe(true);
    expect(result.map((agent) => formatAgentStatus(agent))).toEqual(['未安装', '未安装']);
    expect(result[0].reason).toContain('请先安装并登录');
    expect(result[1].reason).toContain('请先安装并登录');
  });

  it('路径脱敏 home 目录并按上限截断', () => {
    expect(sanitizeAgentPath('/Users/alice/.local/bin/claude')).toBe('~/.local/bin/claude');
    expect(sanitizeAgentPath('/home/bob/.npm/bin/codex')).toBe('~/.npm/bin/codex');
    expect(sanitizeAgentPath('C:\\Users\\bob\\AppData\\codex.exe')).toBe('~\\AppData\\codex.exe');
    const truncated = sanitizeAgentPath(
      '/very/long/install/location/with/many/segments/bin/claude',
      20
    );
    expect(truncated).toHaveLength(20);
    expect(truncated.startsWith('…')).toBe(true);
    expect(truncated).not.toContain('alice');
    expect(sanitizeAgentPath('')).toBe('');
  });
});

describe('Provider 展示纯函数', () => {
  const providers = listCodeProviders({
    providers: [
      makeProvider({
        id: 'deepseek',
        name: 'DeepSeek',
        configured: false,
        model: 'deepseek-chat',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: SECRET
      }),
      makeProvider({
        id: 'nvidia',
        name: 'NVIDIA NIM',
        configured: true,
        keyOptional: true,
        keySource: 'none',
        model: 'nvidia-model',
        baseUrl: 'https://integrate.api.nvidia.com/v1'
      }),
      makeProvider({
        id: 'openai',
        name: 'OpenAI',
        configured: 'true',
        keySource: 'environment',
        model: 'gpt-test',
        baseUrl: 'https://api.openai.com/v1'
      }),
      makeProvider({
        id: 'anthropic',
        name: 'Claude',
        configured: true,
        keySource: 'file',
        model: 'claude-test',
        baseUrl: 'https://user:pass@api.example.test/v1',
        apiKey: SECRET,
        note: `Anthropic\nMessages API`
      }),
      makeProvider({ id: '' }),
      makeProvider({
        id: 'openai',
        name: '重复 OpenAI'
      })
    ]
  });

  it('兼容字段类型并按 Claude、OpenAI、其他顺序整理，且不复制明文密钥', () => {
    expect(providers.map((provider) => provider.id)).toEqual([
      'anthropic',
      'openai',
      'deepseek',
      'nvidia'
    ]);
    expect(providers[0].baseUrl).toBe('https://api.example.test/v1');
    expect(providers[0].note).toBe('Anthropic Messages API');
    expect(providers[1].configured).toBe(true);
    expect(providers[1].detected).toBe(true);
    expect(providers[3].optional).toBe(true);
    expect(providers[0].optional).toBe(false);
    expect(JSON.stringify(providers)).not.toContain(SECRET);
    expect(Object.prototype.hasOwnProperty.call(providers[0].raw, 'apiKey')).toBe(false);
  });

  it('展示四种 Provider 配置状态与永不回显的掩码', () => {
    expect(formatProviderStatus(providers[0])).toBe('已配置 API Key');
    expect(providerStatusTone(providers[0])).toBe('success');
    expect(formatProviderStatus(providers[1])).toBe('已检测环境变量');
    expect(providerStatusTone(providers[1])).toBe('active');
    expect(formatProviderStatus(providers[2])).toBe('未配置');
    expect(providerStatusTone(providers[2])).toBe('muted');
    expect(formatProviderStatus(providers[3])).toBe('仅需 Base URL');
    expect(providerStatusTone(providers[3])).toBe('active');

    expect(maskKey(providers[0])).toBe('***（已保存，不回显）');
    expect(maskKey(providers[1])).toBe('***（环境变量，不回显）');
    expect(maskKey(providers[2])).toBe('***（未配置）');
    expect(maskKey(providers[3])).toBe('***（无需 API Key）');
    expect(maskKey({ configured: true, apiKey: SECRET })).not.toContain(SECRET);
  });

  it('优先选择 anthropic，其次是 openai，再回退首个 Provider', () => {
    expect(pickProvider(providers)?.id).toBe('anthropic');
    expect(pickProvider(providers.filter((provider) => provider.id !== 'anthropic'))?.id).toBe(
      'openai'
    );
    expect(
      pickProvider(
        providers.filter((provider) => provider.id !== 'anthropic' && provider.id !== 'openai')
      )?.id
    ).toBe('deepseek');
    expect(pickProvider([])).toBeNull();
  });

  it('校验 Base URL 的协议、主机、凭据与本机 HTTP 例外', () => {
    expect(validateBaseUrl('')).toBe('');
    expect(validateBaseUrl('https://api.example.test/v1')).toBe('');
    expect(validateBaseUrl('http://localhost:11434/v1')).toBe('');
    expect(validateBaseUrl('http://127.0.0.1:8787/v1')).toBe('');
    expect(validateBaseUrl('http://[::1]:8787/v1')).toBe('');
    expect(validateBaseUrl('ftp://api.example.test/v1')).toContain('http://');
    expect(validateBaseUrl('not-a-url')).toContain('有效');
    expect(validateBaseUrl('https://user:pass@api.example.test/v1')).toContain('用户名或密码');
    expect(validateBaseUrl('http://api.example.test/v1')).toContain('HTTPS');
    expect(validateBaseUrl('https://api.example.test/v1 bad')).toContain('空格');
  });

  it('构造保存 payload 时省略空字段，并让 clearKey 优先于空密钥', () => {
    expect(buildConfigurePayload({ apiKey: '   ', baseUrl: '', model: ' ' })).toEqual({});
    expect(
      buildConfigurePayload({
        apiKey: '  fake-key  ',
        baseUrl: ' https://api.example.test/v1 ',
        model: ' claude-test '
      })
    ).toEqual({
      apiKey: 'fake-key',
      baseUrl: 'https://api.example.test/v1',
      model: 'claude-test'
    });
    const clearPayload = buildConfigurePayload({
      apiKey: 'ignored-new-key',
      clearKey: true
    });
    expect(clearPayload).toEqual({ clearKey: true });
    expect(Object.prototype.hasOwnProperty.call(clearPayload, 'apiKey')).toBe(false);
  });

  it('识别已保存/已检测密钥的 Base URL host 变化，忽略同 host 与无密钥 Provider', () => {
    const fileProvider = providers[0];
    const envProvider = providers[1];
    const optionalProvider = providers[3];

    expect(getBaseUrlHostChange(fileProvider, 'https://proxy.example.test/v1')).toEqual({
      oldHost: 'api.example.test',
      newHost: 'proxy.example.test'
    });
    expect(needsBaseUrlConfirmation(fileProvider, 'https://api.example.test/v2')).toBe(false);
    expect(needsBaseUrlConfirmation(fileProvider, '')).toBe(false);
    expect(needsBaseUrlConfirmation(envProvider, 'https://proxy.example.test/v1')).toBe(true);
    expect(getBaseUrlHostChange(envProvider, 'https://proxy.example.test:8443/v1')).toEqual({
      oldHost: 'api.openai.com',
      newHost: 'proxy.example.test:8443'
    });
    expect(needsBaseUrlConfirmation(optionalProvider, 'https://proxy.example.test/v1')).toBe(false);
    expect(needsBaseUrlConfirmation(providers[2], 'https://proxy.example.test/v1')).toBe(false);
    expect(needsBaseUrlConfirmation(fileProvider, 'not-a-url')).toBe(false);
    expect(
      needsBaseUrlConfirmation(
        { baseUrl: 'https://api.example.test/v1', apiKey: 'raw-key' },
        'https://proxy.example.test/v1'
      )
    ).toBe(true);
  });

  it('构造草稿测试 payload，携带输入与确认标记且不发送 clearKey', () => {
    expect(
      buildProviderTestPayload(
        {
          apiKey: '  draft-key  ',
          baseUrl: ' https://proxy.example.test/v1 ',
          model: ' draft-model ',
          clearKey: true
        },
        true
      )
    ).toEqual({
      apiKey: 'draft-key',
      baseUrl: 'https://proxy.example.test/v1',
      model: 'draft-model',
      confirmBaseUrlChange: true
    });
    expect(buildProviderTestPayload({ apiKey: ' ', baseUrl: '', model: ' ' })).toEqual({});
    expect(hasProviderDraft({ apiKey: 'draft' }, providers[0])).toBe(true);
    expect(hasProviderDraft({ clearKey: true }, providers[0])).toBe(true);
    expect(hasProviderDraft({ baseUrl: providers[0].baseUrl }, providers[0])).toBe(false);
    expect(hasProviderDraft({ model: 'new-model' }, providers[0])).toBe(true);
    expect(hasProviderDraft({ apiKey: '', baseUrl: '', model: '' }, providers[0])).toBe(false);
  });

  it('识别后端 Base URL 确认错误并提取旧/新主机', () => {
    const confirmationError = {
      status: 400,
      code: 'base_url_change_confirmation_required',
      message: 'api.openai.com -> proxy.example.test; resend with confirmBaseUrlChange=true'
    };
    expect(isBaseUrlChangeConfirmationError(confirmationError)).toBe(true);
    expect(
      isBaseUrlChangeConfirmationError({
        code: 'invalid',
        message: 'resend with confirmBaseUrlChange'
      })
    ).toBe(true);
    expect(isBaseUrlChangeConfirmationError({ code: 'provider_call_failed' })).toBe(false);
    expect(
      extractBaseUrlChange(confirmationError, providers[1], 'https://api.openai.com/v1')
    ).toEqual({
      oldHost: 'api.openai.com',
      newHost: 'proxy.example.test'
    });
    expect(
      extractBaseUrlChange(
        { details: { oldHost: 'old.example.test', newHost: 'new.example.test' } },
        providers[1],
        'https://api.openai.com/v1'
      )
    ).toEqual({
      oldHost: 'old.example.test',
      newHost: 'new.example.test'
    });
    expect(
      extractBaseUrlChange(
        {
          status: 400,
          code: 'base_url_change_confirmation_required',
          message: 'resend with confirmBaseUrlChange=true'
        },
        providers[0],
        'https://proxy.example.test/v1'
      )
    ).toEqual({
      oldHost: 'api.example.test',
      newHost: 'proxy.example.test'
    });
    expect(
      extractBaseUrlChange(
        {
          message:
            'https://api.openai.com/v1?secret=hidden -> https://proxy.example.test/v1?token=hidden'
        },
        providers[1],
        'https://api.openai.com/v1'
      )
    ).toEqual({
      oldHost: 'api.openai.com',
      newHost: 'proxy.example.test'
    });
  });

  it('格式化连接测试结果、延迟与草稿标记并截断返回文本', () => {
    const result = formatTestResult({
      ok: true,
      provider: 'anthropic',
      model: 'claude-test',
      text: `OK\n${'x'.repeat(240)}`
    });
    expect(result.startsWith('连接成功：claude-test · 返回：OK ')).toBe(true);
    expect(result).not.toContain('\n');
    expect(result).toContain('…');
    expect(formatTestResult({ ok: true, provider: 'openai' }, 'openai')).toBe(
      '连接成功：openai · 返回：（无文本）'
    );
    expect(
      formatTestResult(
        {
          ok: true,
          provider: 'openai',
          model: 'gpt-draft',
          text: 'OK',
          durationMs: 128.6,
          draft: true
        },
        'openai'
      )
    ).toBe('草稿连接成功（未保存）：gpt-draft · 耗时 129 ms · 返回：OK');
    expect(
      formatTestResult(
        {
          ok: true,
          provider: 'anthropic',
          model: 'claude-draft',
          text: 'ready',
          durationMs: 0
        },
        'anthropic',
        true
      )
    ).toBe('草稿连接成功（未保存）：claude-draft · 耗时 0 ms · 返回：ready');
  });
});

describe('设置错误中文映射', () => {
  it('把 401、超时、网络和 Provider 错误映射为固定中文文案', () => {
    expect(
      formatSetupError(
        { status: 401, code: 'unauthorized', message: `HTTP 401 ${SECRET}` },
        '保存失败'
      )
    ).toBe('认证失败（401），请刷新工作台后重试');
    expect(formatSetupError(new TypeError('Failed to fetch'), '保存失败')).toBe(
      '网络连接失败，请检查本地服务后重试'
    );
    expect(
      formatSetupError({ name: 'AbortError', message: 'The operation was aborted' }, '保存失败')
    ).toBe('请求超时，请检查网络连接后重试');
    expect(
      formatSetupError(
        { status: 409, code: 'provider_not_configured', message: 'missing API key' },
        '保存失败'
      )
    ).toBe('尚未配置可用 API Key，请填写密钥或使用已检测的环境变量');
    expect(
      formatSetupError(
        { status: 502, code: 'provider_call_failed', message: 'HTTP 502 upstream' },
        '测试失败'
      )
    ).toBe('Provider 连接失败，请检查 API Key、模型和 Base URL 后重试');
    expect(
      formatSetupError(
        {
          status: 400,
          code: 'base_url_change_confirmation_required',
          message: 'resend with confirmBaseUrlChange=true'
        },
        '测试失败'
      )
    ).toBe('Base URL 主机已变化，请勾选确认后将现有密钥发送到新主机');
  });

  it('未知错误不会回显原始错误消息或潜在密钥', () => {
    expect(formatSetupError(new Error(`unexpected ${SECRET}`), '请稍后重试')).toBe('请稍后重试');
  });
});
