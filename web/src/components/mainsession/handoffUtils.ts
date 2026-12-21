export interface HandoffCounts {
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
}

export interface HandoffView {
  text: string;
  estimatedTokens: number;
  budgetTokens: number;
  included: HandoffCounts;
  omitted: HandoffCounts;
}

export interface HandoffSessionInfo {
  workspaceId: string;
  agentKind: string;
  title?: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
  providerId?: string;
}

export interface HandoffNewSessionInput extends HandoffSessionInfo {
  title: string;
  handoffText: string;
}

export const DEFAULT_HANDOFF_BUDGET = 16000;
export const MIN_HANDOFF_BUDGET = 1024;
export const MAX_HANDOFF_BUDGET = 64000;
export const BUDGET_RANGE_ERROR = '预算需在 1024–64000 之间';

export const NEW_SESSION_TITLE_MAX_LENGTH = 100;
export const NEW_SESSION_TITLE_FALLBACK = '新会话';
export const NEW_SESSION_TITLE_SUFFIX = ' · 续';

/**
 * 将预算输入解析为 1024..64000 的整数；非数字、小数、越界或非有限值返回 null。
 */
export function parseBudget(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return null;
    return value >= MIN_HANDOFF_BUDGET && value <= MAX_HANDOFF_BUDGET ? value : null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[0-9]+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) return null;
    return parsed >= MIN_HANDOFF_BUDGET && parsed <= MAX_HANDOFF_BUDGET ? parsed : null;
  }

  return null;
}

export function validateBudget(value: unknown): boolean {
  return parseBudget(value) !== null;
}

export function buildNewSessionTitle(title?: string | null): string {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  const base = trimmed || NEW_SESSION_TITLE_FALLBACK;
  return `${base.slice(0, NEW_SESSION_TITLE_MAX_LENGTH)}${NEW_SESSION_TITLE_SUFFIX}`;
}

export function formatTokenUsage(estimatedTokens: number, budgetTokens: number): string {
  return `估算 ${estimatedTokens} / ${budgetTokens} tokens`;
}

export function formatHandoffCounts(counts: HandoffCounts): string {
  return `用户消息 ${counts.userMessages} · 助手消息 ${counts.assistantMessages} · 工具结果 ${counts.toolResults}`;
}

export function formatIncludedOmitted(included: HandoffCounts, omitted: HandoffCounts): string;
export function formatIncludedOmitted(handoff: Pick<HandoffView, 'included' | 'omitted'>): string;
export function formatIncludedOmitted(
  includedOrHandoff: HandoffCounts | Pick<HandoffView, 'included' | 'omitted'>,
  omitted?: HandoffCounts
): string {
  const isHandoff =
    omitted === undefined && 'included' in includedOrHandoff && 'omitted' in includedOrHandoff;
  const included = isHandoff
    ? (includedOrHandoff as Pick<HandoffView, 'included' | 'omitted'>).included
    : (includedOrHandoff as HandoffCounts);
  const omittedCounts = isHandoff
    ? (includedOrHandoff as Pick<HandoffView, 'included' | 'omitted'>).omitted
    : omitted;

  if (!omittedCounts) return `已包含 ${formatHandoffCounts(included)}`;
  return `已包含 ${formatHandoffCounts(included)}；已省略 ${formatHandoffCounts(omittedCounts)}`;
}
