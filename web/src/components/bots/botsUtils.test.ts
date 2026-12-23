import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOT_AGENT_KINDS,
  BOT_PERMISSION_MODES,
  BOT_STATUS_FILTERS,
  BOTS_FILTER_QUERY_MAX,
  BOTS_FILTER_STORAGE_KEY,
  automationTriggerText,
  botAvatarText,
  botCounts,
  botStatusLabel,
  botStatusTone,
  boundAutomations,
  buildBotIntroMessage,
  defaultBotsFilterState,
  draftFromBot,
  draftFromTemplate,
  emptyBotDraft,
  filterBots,
  formatBotTime,
  loadBotsFilterState,
  memoryPreview,
  normalizeBotsFilterState,
  runStatusLabel,
  runStatusTone,
  saveBotsFilterState,
  validateBotDraft,
  type AutomationLite,
  type BotDraft,
  type BotRecord,
  type BotsFilterState,
  type BotStatusFilter,
  type BotTemplate
} from './botsUtils';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) ?? null) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    }
  };
}

const templates: BotTemplate[] = [
  {
    id: 'fix-ci',
    name: '修 CI',
    description: '修复 CI 失败',
    purpose: '定位并修复持续集成失败',
    soul: '# 修 CI\n先看日志。'
  },
  {
    id: 'review',
    name: '审阅',
    description: '审阅 PR 改动',
    purpose: '审阅代码改动并给出意见',
    soul: '# 审阅\n关注正确性。'
  }
];

function makeBot(overrides: Partial<BotRecord> = {}): BotRecord {
  return {
    id: 'bot-111111111111',
    name: '修 CI 同事',
    avatar: '🛠️',
    purpose: '定位并修复持续集成失败',
    templateId: 'fix-ci',
    workspaceId: 'ws-1',
    agentKind: 'claude',
    model: 'claude-sonnet-5-6',
    permissionMode: 'auto-edits',
    automationIds: [],
    soul: '# SOUL',
    memory: '# MEMORY',
    soulFile: '/state/bots/bot-1/SOUL.md',
    memoryFile: '/state/bots/bot-1/MEMORY.md',
    enabled: true,
    disabledAt: '',
    createdAt: '2026-12-17T08:00:00Z',
    updatedAt: '2026-12-17T08:00:00Z',
    ...overrides
  };
}

function validDraft(overrides: Partial<BotDraft> = {}): BotDraft {
  return {
    ...emptyBotDraft(),
    name: '修 CI 同事',
    purpose: '定位并修复持续集成失败',
    ...overrides
  };
}

const automations: AutomationLite[] = [
  { id: 'auto-1', name: '每日巡检', trigger: { type: 'interval', everySeconds: 3600 } },
  { id: 'auto-2', name: 'PR 事件', trigger: { type: 'webhook' } },
  { id: 'auto-3', name: '未配置', trigger: {} }
];

describe('botsUtils constants', () => {
  it('exposes the fixed option lists', () => {
    expect(BOT_AGENT_KINDS).toEqual([
      { id: 'claude', label: 'Claude Code' },
      { id: 'codex', label: 'Codex' },
      { id: 'gemini', label: 'Gemini CLI' }
    ]);
    expect(BOT_PERMISSION_MODES).toEqual([
      { id: 'supervised', label: '每步确认' },
      { id: 'auto-edits', label: '自动改文件' },
      { id: 'auto', label: '自动执行' }
    ]);
    expect(BOT_STATUS_FILTERS).toEqual([
      { id: 'all', label: '全部' },
      { id: 'enabled', label: '启用中' },
      { id: 'disabled', label: '已停用' }
    ]);
  });
});

describe('emptyBotDraft / draftFromBot / draftFromTemplate', () => {
  it('returns the default draft', () => {
    expect(emptyBotDraft()).toEqual({
      name: '',
      avatar: '',
      purpose: '',
      templateId: '',
      workspaceId: '',
      agentKind: 'claude',
      model: '',
      permissionMode: 'auto-edits',
      soul: ''
    });
  });

  it('prefills purpose and soul for a known template and ignores unknown ones', () => {
    expect(emptyBotDraft(templates, 'review')).toMatchObject({
      templateId: 'review',
      purpose: '审阅代码改动并给出意见',
      soul: '# 审阅\n关注正确性。',
      agentKind: 'claude',
      permissionMode: 'auto-edits'
    });
    expect(emptyBotDraft(templates, 'missing')).toEqual(emptyBotDraft());
    expect(emptyBotDraft(undefined, 'review')).toEqual(emptyBotDraft());
  });

  it('builds a draft from an existing bot', () => {
    const bot = makeBot({ name: '审阅同事', soul: 'soul-body' });
    expect(draftFromBot(bot)).toEqual({
      name: '审阅同事',
      avatar: '🛠️',
      purpose: '定位并修复持续集成失败',
      templateId: 'fix-ci',
      workspaceId: 'ws-1',
      agentKind: 'claude',
      model: 'claude-sonnet-5-6',
      permissionMode: 'auto-edits',
      soul: 'soul-body'
    });
  });

  it('applies a template on top of a base draft', () => {
    const base = validDraft({ name: '保留名称', workspaceId: 'ws-9', templateId: 'old' });
    expect(draftFromTemplate(templates[1], base)).toEqual({
      ...base,
      templateId: 'review',
      purpose: '审阅代码改动并给出意见',
      soul: '# 审阅\n关注正确性。'
    });
    expect(draftFromTemplate(templates[0])).toMatchObject({
      name: '',
      templateId: 'fix-ci',
      purpose: '定位并修复持续集成失败',
      soul: '# 修 CI\n先看日志。'
    });
  });
});

describe('validateBotDraft', () => {
  it('accepts a valid draft', () => {
    expect(validateBotDraft(validDraft(), templates)).toBe('');
    expect(validateBotDraft(validDraft({ templateId: 'review' }), templates)).toBe('');
    expect(validateBotDraft(validDraft({ templateId: '' }), templates)).toBe('');
  });

  it('validates name', () => {
    expect(validateBotDraft(validDraft({ name: '' }), templates)).toBe('请填写同事名称（1–40 字）');
    expect(validateBotDraft(validDraft({ name: '   ' }), templates)).toBe(
      '请填写同事名称（1–40 字）'
    );
    expect(validateBotDraft(validDraft({ name: '名'.repeat(40) }), templates)).toBe('');
    expect(validateBotDraft(validDraft({ name: '名'.repeat(41) }), templates)).toBe(
      '名称不能超过 40 字'
    );
  });

  it('validates purpose', () => {
    expect(validateBotDraft(validDraft({ purpose: '' }), templates)).toBe('请填写职责（1–500 字）');
    expect(validateBotDraft(validDraft({ purpose: '   ' }), templates)).toBe(
      '请填写职责（1–500 字）'
    );
    expect(validateBotDraft(validDraft({ purpose: '责'.repeat(500) }), templates)).toBe('');
    expect(validateBotDraft(validDraft({ purpose: '责'.repeat(501) }), templates)).toBe(
      '职责不能超过 500 字'
    );
  });

  it('validates avatar, template, agent, permission, model and soul', () => {
    expect(validateBotDraft(validDraft({ avatar: 'a'.repeat(8) }), templates)).toBe('');
    expect(validateBotDraft(validDraft({ avatar: 'a'.repeat(9) }), templates)).toBe(
      '头像最多 8 个字符'
    );
    expect(validateBotDraft(validDraft({ templateId: 'nope' }), templates)).toBe(
      '请选择有效的模板'
    );
    expect(validateBotDraft(validDraft({ agentKind: 'unknown' }), templates)).toBe(
      'Agent 类型无效'
    );
    expect(validateBotDraft(validDraft({ permissionMode: 'full' }), templates)).toBe(
      '权限模式无效'
    );
    expect(validateBotDraft(validDraft({ model: 'm'.repeat(60) }), templates)).toBe('');
    expect(validateBotDraft(validDraft({ model: 'm'.repeat(61) }), templates)).toBe(
      '模型名称不能超过 60 个字符'
    );
    expect(validateBotDraft(validDraft({ soul: 's'.repeat(20000) }), templates)).toBe('');
    expect(validateBotDraft(validDraft({ soul: 's'.repeat(20001) }), templates)).toBe(
      'SOUL.md 不能超过 20000 个字符'
    );
  });
});

describe('buildBotIntroMessage', () => {
  it('builds the exact intro message', () => {
    const bot = makeBot({
      name: '审阅同事',
      purpose: '审阅 PR',
      soul: ' 你是审阅者 ',
      memory: '\n记住约定\n'
    });
    expect(buildBotIntroMessage(bot)).toBe(
      '你是 审阅同事（审阅 PR）。\n\n你是审阅者\n\n记住约定\n\n请先自我介绍并等待任务。'
    );
  });

  it('renders placeholders for blank soul and memory', () => {
    const bot = makeBot({ name: '新同事', purpose: '待命', soul: '   ', memory: '' });
    expect(buildBotIntroMessage(bot)).toBe(
      '你是 新同事（待命）。\n\n（SOUL.md 为空）\n\n（MEMORY.md 为空）\n\n请先自我介绍并等待任务。'
    );
  });
});

describe('botAvatarText / botStatusLabel / botStatusTone', () => {
  it('prefers avatar, then the first name character, then AI', () => {
    expect(botAvatarText(makeBot({ avatar: ' 🤖 ', name: 'Alice' }))).toBe('🤖');
    expect(botAvatarText(makeBot({ avatar: '   ', name: '  小助手 ' }))).toBe('小');
    expect(botAvatarText(makeBot({ avatar: '', name: '' }))).toBe('AI');
  });

  it('maps enabled state to label and tone', () => {
    const enabled = makeBot({ enabled: true });
    const disabled = makeBot({ enabled: false, disabledAt: '2026-12-17T09:00:00Z' });
    expect(botStatusLabel(enabled)).toBe('启用中');
    expect(botStatusLabel(disabled)).toBe('已停用');
    expect(botStatusTone(enabled)).toBe('ok');
    expect(botStatusTone(disabled)).toBe('muted');
  });
});

describe('filterBots / botCounts', () => {
  const bots = [
    makeBot({ id: 'bot-1', name: '修 CI 同事', purpose: '修复构建', templateId: 'fix-ci' }),
    makeBot({
      id: 'bot-2',
      name: '审阅同事',
      purpose: 'Review PR',
      templateId: 'review',
      enabled: false
    }),
    makeBot({ id: 'bot-3', name: '巡检同事', purpose: '每天巡检', templateId: 'watch' })
  ];

  it('matches query case-insensitively on name, purpose and templateId', () => {
    expect(filterBots(bots, '', 'all').map((bot) => bot.id)).toEqual(['bot-1', 'bot-2', 'bot-3']);
    expect(filterBots(bots, 'ci', 'all').map((bot) => bot.id)).toEqual(['bot-1']);
    expect(filterBots(bots, 'review', 'all').map((bot) => bot.id)).toEqual(['bot-2']);
    expect(filterBots(bots, '巡检', 'all').map((bot) => bot.id)).toEqual(['bot-3']);
    expect(filterBots(bots, '  CI  ', 'all').map((bot) => bot.id)).toEqual(['bot-1']);
    expect(filterBots(bots, 'nothing', 'all')).toEqual([]);
  });

  it('filters by enabled status', () => {
    expect(filterBots(bots, '', 'enabled').map((bot) => bot.id)).toEqual(['bot-1', 'bot-3']);
    expect(filterBots(bots, '', 'disabled').map((bot) => bot.id)).toEqual(['bot-2']);
    expect(filterBots(bots, 'review', 'enabled')).toEqual([]);
  });

  it('counts bots by status', () => {
    expect(botCounts(bots)).toEqual({ total: 3, enabled: 2, disabled: 1 });
    expect(botCounts([])).toEqual({ total: 0, enabled: 0, disabled: 0 });
  });
});

describe('normalizeBotsFilterState', () => {
  it('keeps a valid query and status and trims the query', () => {
    expect(normalizeBotsFilterState({ query: '  review  ', status: 'enabled' })).toEqual({
      query: 'review',
      status: 'enabled'
    });
    expect(normalizeBotsFilterState({ query: 'ci', status: 'disabled' })).toEqual({
      query: 'ci',
      status: 'disabled'
    });
    expect(normalizeBotsFilterState({ query: '', status: 'all' })).toEqual({
      query: '',
      status: 'all'
    });
  });

  it('falls back to all for unknown statuses and empty query for non-strings', () => {
    expect(normalizeBotsFilterState({ query: 'review', status: 'bogus' })).toEqual({
      query: 'review',
      status: 'all'
    });
    expect(normalizeBotsFilterState({ query: 'review', status: 'ENABLED' })).toEqual({
      query: 'review',
      status: 'all'
    });
    expect(normalizeBotsFilterState({ query: 'review' })).toEqual({
      query: 'review',
      status: 'all'
    });
    expect(normalizeBotsFilterState({ status: 'disabled' })).toEqual({
      query: '',
      status: 'disabled'
    });
    for (const query of [42, null, undefined, {}, ['review'], true]) {
      expect(normalizeBotsFilterState({ query, status: 'enabled' })).toEqual({
        query: '',
        status: 'enabled'
      });
    }
  });

  it('truncates overlong queries to 200 characters after trimming', () => {
    expect(BOTS_FILTER_QUERY_MAX).toBe(200);
    expect(normalizeBotsFilterState({ query: 'a'.repeat(200), status: 'all' }).query).toBe(
      'a'.repeat(200)
    );
    const result = normalizeBotsFilterState({
      query: `  ${'x'.repeat(250)}  `,
      status: 'all'
    });
    expect(result.query).toBe('x'.repeat(BOTS_FILTER_QUERY_MAX));
    expect(
      normalizeBotsFilterState({ query: `   ${'a'.repeat(210)}   `, status: 'all' }).query
    ).toBe('a'.repeat(BOTS_FILTER_QUERY_MAX));
  });

  it('returns defaults for non-object input', () => {
    const expected = { query: '', status: 'all' };
    for (const raw of [null, undefined, 'review', 42, true, [], ['review'], () => {}]) {
      expect(normalizeBotsFilterState(raw)).toEqual(expected);
    }
  });

  it('returns a fresh default state each call', () => {
    const first = defaultBotsFilterState();
    expect(first).toEqual({ query: '', status: 'all' });
    first.query = 'mutated';
    expect(defaultBotsFilterState()).toEqual({ query: '', status: 'all' });
  });
});

describe('loadBotsFilterState / saveBotsFilterState', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('exposes the filter storage key', () => {
    expect(BOTS_FILTER_STORAGE_KEY).toBe('agent-office.bots.filters.v1');
  });

  it('returns defaults when nothing is stored or the stored data is invalid', () => {
    expect(loadBotsFilterState()).toEqual(defaultBotsFilterState());

    window.localStorage.setItem(BOTS_FILTER_STORAGE_KEY, '{not json');
    expect(loadBotsFilterState()).toEqual(defaultBotsFilterState());

    for (const raw of ['"review"', '["review"]', 'null', '42', 'true']) {
      window.localStorage.setItem(BOTS_FILTER_STORAGE_KEY, raw);
      expect(loadBotsFilterState()).toEqual(defaultBotsFilterState());
    }
  });

  it('round-trips a saved filter state through localStorage', () => {
    const state: BotsFilterState = { query: 'review', status: 'enabled' };
    saveBotsFilterState(state);
    expect(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY)).toBe(JSON.stringify(state));
    expect(loadBotsFilterState()).toEqual(state);
  });

  it('normalizes stored data when loading', () => {
    window.localStorage.setItem(
      BOTS_FILTER_STORAGE_KEY,
      JSON.stringify({ query: ` ${'x'.repeat(250)} `, status: 'bogus' })
    );
    expect(loadBotsFilterState()).toEqual({
      query: 'x'.repeat(BOTS_FILTER_QUERY_MAX),
      status: 'all'
    });
  });

  it('reads through an explicit storage and swallows getItem errors', () => {
    const getItem = vi.fn((_key: string) => JSON.stringify({ query: 'ci', status: 'disabled' }));
    expect(loadBotsFilterState({ getItem } as unknown as Storage)).toEqual({
      query: 'ci',
      status: 'disabled'
    });
    expect(getItem).toHaveBeenCalledWith(BOTS_FILTER_STORAGE_KEY);

    expect(loadBotsFilterState({ getItem: () => null } as unknown as Storage)).toEqual(
      defaultBotsFilterState()
    );
    expect(
      loadBotsFilterState({
        getItem: () => {
          throw new Error('storage blocked');
        }
      } as unknown as Storage)
    ).toEqual(defaultBotsFilterState());
    expect(loadBotsFilterState(null as unknown as Storage)).toEqual(defaultBotsFilterState());
  });

  it('writes normalized JSON and swallows setItem errors', () => {
    const setItem = vi.fn();
    const storage = { setItem } as unknown as Storage;
    saveBotsFilterState({ query: '  review  ', status: 'enabled' }, storage);
    expect(setItem).toHaveBeenCalledWith(
      BOTS_FILTER_STORAGE_KEY,
      JSON.stringify({ query: 'review', status: 'enabled' })
    );

    setItem.mockClear();
    saveBotsFilterState({ query: 'x'.repeat(250), status: 'bogus' as BotStatusFilter }, storage);
    expect(setItem).toHaveBeenCalledWith(
      BOTS_FILTER_STORAGE_KEY,
      JSON.stringify({ query: 'x'.repeat(BOTS_FILTER_QUERY_MAX), status: 'all' })
    );

    expect(() =>
      saveBotsFilterState({ query: 'review', status: 'enabled' }, {
        setItem: () => {
          throw new Error('quota exceeded');
        }
      } as unknown as Storage)
    ).not.toThrow();
    expect(() =>
      saveBotsFilterState({ query: 'review', status: 'enabled' }, null as unknown as Storage)
    ).not.toThrow();
  });
});

describe('boundAutomations / automationTriggerText', () => {
  it('resolves bindings in automationIds order and ignores missing ids', () => {
    const bot = makeBot({ automationIds: ['auto-2', 'missing', 'auto-1'] });
    expect(boundAutomations(bot, automations).map((automation) => automation.id)).toEqual([
      'auto-2',
      'auto-1'
    ]);
    expect(boundAutomations(makeBot({ automationIds: [] }), automations)).toEqual([]);
  });

  it('formats trigger descriptions', () => {
    expect(automationTriggerText({ type: 'webhook' })).toBe('Webhook 触发');
    expect(automationTriggerText({ type: 'interval', everySeconds: 300 })).toBe('每 300 秒');
    expect(automationTriggerText({ type: 'interval' })).toBe('每 0 秒');
    expect(automationTriggerText({})).toBe('未配置触发');
    expect(automationTriggerText(undefined)).toBe('未配置触发');
    expect(automationTriggerText({ type: 'cron' })).toBe('未配置触发');
  });
});

describe('runStatusLabel / runStatusTone', () => {
  it('maps run statuses to Chinese labels and tones', () => {
    expect(runStatusLabel('succeeded')).toBe('成功');
    expect(runStatusLabel('ok')).toBe('成功');
    expect(runStatusLabel('failed')).toBe('失败');
    expect(runStatusLabel('running')).toBe('运行中');
    expect(runStatusLabel('queued')).toBe('排队中');
    expect(runStatusLabel('pending')).toBe('排队中');
    expect(runStatusLabel('weird')).toBe('未知');
    expect(runStatusLabel('')).toBe('未知');

    expect(runStatusTone('succeeded')).toBe('ok');
    expect(runStatusTone('ok')).toBe('ok');
    expect(runStatusTone('failed')).toBe('danger');
    expect(runStatusTone('running')).toBe('active');
    expect(runStatusTone('queued')).toBe('muted');
    expect(runStatusTone('pending')).toBe('muted');
    expect(runStatusTone('weird')).toBe('muted');
  });
});

describe('memoryPreview / formatBotTime', () => {
  it('compresses whitespace and truncates long memory', () => {
    expect(memoryPreview('')).toBe('');
    expect(memoryPreview('   \n\t  ')).toBe('');
    expect(memoryPreview('  第一行\n\n第二行\t第三行  ')).toBe('第一行 第二行 第三行');

    const long = 'a'.repeat(150);
    const preview = memoryPreview(long, 120);
    expect(preview).toBe(`${'a'.repeat(120)}…`);
    expect(preview.length).toBe(121);
    expect(memoryPreview('a'.repeat(120), 120)).toBe('a'.repeat(120));
    expect(memoryPreview('short', 10)).toBe('short');
  });

  it('formats valid ISO timestamps in local MM-DD HH:mm and rejects invalid input', () => {
    const iso = new Date(2026, 11, 17, 8, 5).toISOString();
    expect(formatBotTime(iso)).toBe('12-17 08:05');
    const singleDigit = new Date(2026, 0, 2, 3, 4).toISOString();
    expect(formatBotTime(singleDigit)).toBe('01-02 03:04');
    expect(formatBotTime('')).toBe('');
    expect(formatBotTime('   ')).toBe('');
    expect(formatBotTime('not-a-date')).toBe('');
  });
});
