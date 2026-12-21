export interface SessionContextView {
  estimatedTokens: number;
  budgetTokens: number;
  usageRatio: number;
  source: 'provider' | 'estimate';
  lastTurn?: { usage?: Record<string, unknown>; costUsd?: number; durationMs?: number } | null;
  eventCount: number;
  scannedEvents: number;
}

export interface QuickAskResultView {
  answer: string;
  model?: string;
  provider?: string;
  tokensIn?: number;
  tokensOut?: number;
  durationMs?: number;
  pack?: { estimatedTokens?: number; eventCount?: number };
}

export const MAX_QUESTION_LENGTH = 2000;

const CJK_PATTERN = /[\u3400-\u9fff]/;

const ERROR_MESSAGE_BY_CODE: Record<string, string> = {
  provider_not_configured: '尚未配置可用的 Provider，请先在设置中配置 API Key',
  session_not_found: '会话不存在或已被删除',
  bad_request: '请求参数有误：问题内容不符合要求，请检查后重试',
  bad_handoff_budget: '交接预算需在 1024–64000 之间',
  timeout: '请求超时，请重试'
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractErrorCode(error: unknown): string {
  if (!isRecord(error)) return '';
  if (typeof error.code === 'string') return error.code.trim();
  if (isRecord(error.payload) && typeof error.payload.code === 'string') {
    return error.payload.code.trim();
  }
  return '';
}

function extractErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error.trim();
  if (error instanceof Error) return error.message.trim();
  if (isRecord(error)) {
    if (typeof error.message === 'string') return error.message.trim();
    if (typeof error.error === 'string') return error.error.trim();
  }
  return '';
}

export function formatTokens(value: unknown): string {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return '0';
  const safe = Math.max(0, numeric);
  if (safe < 1000) return String(Math.round(safe));
  const rounded = Math.round((safe / 1000) * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}k`;
}

export function formatCostUsd(value: unknown): string {
  const cost = toFiniteNumber(value);
  if (cost === null || cost < 0) return '';
  return `$${cost.toFixed(2)}`;
}

export function formatDurationMs(value: unknown): string {
  const duration = toFiniteNumber(value);
  if (duration === null || duration < 0) return '';
  return `${Math.round(duration)}ms`;
}

export function formatUsagePercent(value: unknown): string {
  const ratio = toFiniteNumber(value);
  if (ratio === null || ratio < 0) return '0%';
  const percent = ratio * 100;
  if (percent >= 100) return `${Math.round(percent)}%`;
  const rounded = Math.round(percent * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

export function contextSourceLabel(source: unknown): string {
  return source === 'provider' ? '最近一轮' : '估算';
}

export function quickAskErrorMessage(error: unknown, fallback: string): string {
  const safeFallback = fallback.trim() || '快问快答失败，请重试';
  const message = extractErrorMessage(error);
  const code = extractErrorCode(error) || (ERROR_MESSAGE_BY_CODE[message] ? message : '');
  if (code && ERROR_MESSAGE_BY_CODE[code]) return ERROR_MESSAGE_BY_CODE[code];

  if (message) {
    const stripped = message.replace(/^[A-Za-z0-9_.-]+\s*\(\d+\)\s*[：:]\s*/, '').trim();
    if (CJK_PATTERN.test(stripped)) return stripped;
    if (CJK_PATTERN.test(message)) return message;
  }
  return safeFallback;
}

export function validateQuestion(text: unknown): string {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return '请输入问题';
  if (value.length > MAX_QUESTION_LENGTH) return `问题不能超过 ${MAX_QUESTION_LENGTH} 字`;
  return '';
}
