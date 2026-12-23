/**
 * AI 同事（bots）看板共享类型与纯函数。
 *
 * 这里不依赖 React 或网络层，方便 BotsBoard / BotCard / BotEditor 及测试复用。
 */

export interface BotTemplate {
  id: string;
  name: string;
  description: string;
  purpose: string;
  soul: string;
}

export interface BotRecord {
  id: string;
  name: string;
  avatar: string;
  purpose: string;
  templateId: string;
  workspaceId: string;
  agentKind: string;
  model: string;
  permissionMode: string;
  automationIds: string[];
  soul: string;
  memory: string;
  soulFile: string;
  memoryFile: string;
  enabled: boolean;
  disabledAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotRunRow {
  id: string;
  automationId: string;
  automationName: string;
  trigger: string;
  status: string;
  actionType: string;
  result: unknown;
  error: string;
  createdAt: string;
  finishedAt: string;
}

export interface AutomationLite {
  id: string;
  name: string;
  enabled?: boolean;
  description?: string;
  trigger?: { type?: string; everySeconds?: number };
}

export interface WorkspaceLite {
  id: string;
  name: string;
}

export interface BotDraft {
  name: string;
  avatar: string;
  purpose: string;
  templateId: string;
  workspaceId: string;
  agentKind: string;
  model: string;
  permissionMode: string;
  soul: string;
}

export interface BotEditorComponentProps {
  open: boolean;
  mode: 'create' | 'edit';
  bot: BotRecord | null;
  templates: BotTemplate[];
  workspaces: WorkspaceLite[];
  automations: AutomationLite[];
  busy?: boolean;
  error?: string;
  onClose: () => void;
  onSubmit: (draft: BotDraft) => void | Promise<void>;
  onWriteMemory?: (mode: 'append' | 'overwrite', content: string) => void | Promise<void>;
  onBindAutomation?: (automationId: string) => void | Promise<void>;
  onUnbindAutomation?: (automationId: string) => void | Promise<void>;
}

export const BOT_AGENT_KINDS: Array<{ id: string; label: string }> = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'gemini', label: 'Gemini CLI' }
];

export const BOT_PERMISSION_MODES: Array<{ id: string; label: string }> = [
  { id: 'supervised', label: '每步确认' },
  { id: 'auto-edits', label: '自动改文件' },
  { id: 'auto', label: '自动执行' }
];

export const BOT_STATUS_FILTERS: Array<{
  id: 'all' | 'enabled' | 'disabled';
  label: string;
}> = [
  { id: 'all', label: '全部' },
  { id: 'enabled', label: '启用中' },
  { id: 'disabled', label: '已停用' }
];

function emptyBaseDraft(): BotDraft {
  return {
    name: '',
    avatar: '',
    purpose: '',
    templateId: '',
    workspaceId: '',
    agentKind: 'claude',
    model: '',
    permissionMode: 'auto-edits',
    soul: ''
  };
}

export function emptyBotDraft(templates?: BotTemplate[], templateId?: string): BotDraft {
  const draft = emptyBaseDraft();
  if (!templateId || !Array.isArray(templates)) return draft;
  const template = templates.find((item) => item.id === templateId);
  if (!template) return draft;
  return {
    ...draft,
    templateId: template.id,
    purpose: template.purpose,
    soul: template.soul
  };
}

export function draftFromBot(bot: BotRecord): BotDraft {
  return {
    name: bot.name || '',
    avatar: bot.avatar || '',
    purpose: bot.purpose || '',
    templateId: bot.templateId || '',
    workspaceId: bot.workspaceId || '',
    agentKind: bot.agentKind || 'claude',
    model: bot.model || '',
    permissionMode: bot.permissionMode || 'auto-edits',
    soul: bot.soul || ''
  };
}

export function draftFromTemplate(template: BotTemplate, base?: BotDraft): BotDraft {
  return {
    ...(base || emptyBotDraft()),
    templateId: template.id,
    purpose: template.purpose,
    soul: template.soul
  };
}

export function validateBotDraft(draft: BotDraft, templates: BotTemplate[]): string {
  const name = (draft.name || '').trim();
  if (!name) return '请填写同事名称（1–40 字）';
  if (name.length > 40) return '名称不能超过 40 字';

  const purpose = (draft.purpose || '').trim();
  if (!purpose) return '请填写职责（1–500 字）';
  if (purpose.length > 500) return '职责不能超过 500 字';

  const avatar = (draft.avatar || '').trim();
  if (avatar.length > 8) return '头像最多 8 个字符';

  const templateId = (draft.templateId || '').trim();
  if (templateId) {
    const known = Array.isArray(templates) && templates.some((item) => item.id === templateId);
    if (!known) return '请选择有效的模板';
  }

  if (!BOT_AGENT_KINDS.some((kind) => kind.id === draft.agentKind)) return 'Agent 类型无效';
  if (!BOT_PERMISSION_MODES.some((mode) => mode.id === draft.permissionMode)) {
    return '权限模式无效';
  }

  const model = (draft.model || '').trim();
  if (model.length > 60) return '模型名称不能超过 60 个字符';

  if ((draft.soul || '').length > 20000) return 'SOUL.md 不能超过 20000 个字符';

  return '';
}

export function buildBotIntroMessage(bot: BotRecord): string {
  const soul = (bot.soul || '').trim();
  const memory = (bot.memory || '').trim();
  return `你是 ${bot.name}（${bot.purpose}）。\n\n${soul || '（SOUL.md 为空）'}\n\n${
    memory || '（MEMORY.md 为空）'
  }\n\n请先自我介绍并等待任务。`;
}

export function botAvatarText(bot: BotRecord): string {
  const avatar = (bot.avatar || '').trim();
  if (avatar) return avatar;
  const name = (bot.name || '').trim();
  if (name) return Array.from(name)[0];
  return 'AI';
}

export function botStatusLabel(bot: BotRecord): string {
  return bot.enabled ? '启用中' : '已停用';
}

export function botStatusTone(bot: BotRecord): 'ok' | 'muted' {
  return bot.enabled ? 'ok' : 'muted';
}

export type BotStatusFilter = 'all' | 'enabled' | 'disabled';

export function filterBots(bots: BotRecord[], query: string, status: BotStatusFilter): BotRecord[] {
  const keyword = (query || '').trim().toLowerCase();
  return (bots || []).filter((bot) => {
    if (status === 'enabled' && !bot.enabled) return false;
    if (status === 'disabled' && bot.enabled) return false;
    if (!keyword) return true;
    const haystack = [bot.name, bot.purpose, bot.templateId];
    return haystack.some((value) => (value || '').toLowerCase().includes(keyword));
  });
}

export const BOTS_FILTER_STORAGE_KEY = 'agent-office.bots.filters.v1';
export const BOTS_FILTER_QUERY_MAX = 200;

export interface BotsFilterState {
  query: string;
  status: BotStatusFilter;
}

export function defaultBotsFilterState(): BotsFilterState {
  return { query: '', status: 'all' };
}

export function normalizeBotsFilterState(raw: unknown): BotsFilterState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultBotsFilterState();
  }
  const record = raw as { query?: unknown; status?: unknown };
  const status = BOT_STATUS_FILTERS.some((filter) => filter.id === record.status)
    ? (record.status as BotStatusFilter)
    : 'all';
  const query =
    typeof record.query === 'string' ? record.query.trim().slice(0, BOTS_FILTER_QUERY_MAX) : '';
  return { query, status };
}

function defaultFilterStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadBotsFilterState(storage?: Storage): BotsFilterState {
  const target = storage === undefined ? defaultFilterStorage() : storage;
  if (!target) return defaultBotsFilterState();
  try {
    const raw = target.getItem(BOTS_FILTER_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return defaultBotsFilterState();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return defaultBotsFilterState();
    }
    return normalizeBotsFilterState(parsed);
  } catch {
    return defaultBotsFilterState();
  }
}

export function saveBotsFilterState(state: BotsFilterState, storage?: Storage): void {
  const target = storage === undefined ? defaultFilterStorage() : storage;
  if (!target) return;
  try {
    target.setItem(BOTS_FILTER_STORAGE_KEY, JSON.stringify(normalizeBotsFilterState(state)));
  } catch {
    // localStorage may be unavailable or quota-limited; preference is best-effort.
  }
}

export function botCounts(bots: BotRecord[]): { total: number; enabled: number; disabled: number } {
  let enabled = 0;
  for (const bot of bots || []) {
    if (bot.enabled) enabled += 1;
  }
  const total = (bots || []).length;
  return { total, enabled, disabled: total - enabled };
}

export function boundAutomations(bot: BotRecord, automations: AutomationLite[]): AutomationLite[] {
  const byId = new Map<string, AutomationLite>();
  for (const automation of automations || []) {
    byId.set(automation.id, automation);
  }
  const result: AutomationLite[] = [];
  for (const id of bot.automationIds || []) {
    const automation = byId.get(id);
    if (automation) result.push(automation);
  }
  return result;
}

export function automationTriggerText(trigger?: { type?: string; everySeconds?: number }): string {
  const type = trigger?.type;
  if (type === 'webhook') return 'Webhook 触发';
  if (type === 'interval') return `每 ${trigger?.everySeconds || 0} 秒`;
  return '未配置触发';
}

export function runStatusLabel(status: string): string {
  const key = String(status || '')
    .trim()
    .toLowerCase();
  if (key === 'succeeded' || key === 'ok') return '成功';
  if (key === 'failed') return '失败';
  if (key === 'running') return '运行中';
  if (key === 'queued' || key === 'pending') return '排队中';
  return '未知';
}

export function runStatusTone(status: string): 'ok' | 'danger' | 'active' | 'muted' {
  const key = String(status || '')
    .trim()
    .toLowerCase();
  if (key === 'succeeded' || key === 'ok') return 'ok';
  if (key === 'failed') return 'danger';
  if (key === 'running') return 'active';
  return 'muted';
}

export function memoryPreview(memory: string, limit = 120): string {
  const compact = String(memory || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact) return '';
  if (compact.length <= limit) return compact;
  return `${compact.slice(0, limit)}…`;
}

export function formatBotTime(iso: string): string {
  if (typeof iso !== 'string' || !iso.trim()) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}
