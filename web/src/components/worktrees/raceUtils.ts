export const RACE_MIN_AGENTS = 2;
export const RACE_MAX_AGENTS = 4;
export const RACE_PROMPT_MAX = 8000;
export const RACE_DEFAULT_PERMISSION_MODE = 'auto-edits';

export interface RaceAgentOption {
  id: string;
  name: string;
  ready: boolean;
  reason?: string;
  state?: string;
  supportsModel?: boolean;
  supportsEffort?: boolean;
  supportedEfforts?: string[];
  permissionModes?: string[];
}

export interface RaceAgentDraft {
  agentKind: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
}

export interface RaceRequest {
  workspaceId: string;
  prompt: string;
  agents: RaceAgentDraft[];
}

export interface RaceResultItem {
  agentKind?: string;
  agentName?: string;
  status?: string;
  taskId?: string;
  dispatchId?: string;
  codeRunId?: string;
  error?: string;
}

export interface RaceResult {
  run?: { id?: string; objective?: string; status?: string };
  items?: RaceResultItem[];
  count?: number;
}

const RACE_ERROR_FALLBACK = '启动竞速失败，请重试';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function raceComboKey(agent: RaceAgentDraft): string {
  const agentKind = typeof agent?.agentKind === 'string' ? agent.agentKind : '';
  const model = typeof agent?.model === 'string' ? agent.model : '';
  const effort = typeof agent?.effort === 'string' ? agent.effort : '';
  const permissionMode = typeof agent?.permissionMode === 'string' ? agent.permissionMode : '';
  return `${agentKind}|${model}|${effort}|${permissionMode}`;
}

export function validateRaceDraft(input: {
  workspaceId?: string;
  prompt: string;
  agents: RaceAgentDraft[];
}): string {
  const workspaceId = readText(input?.workspaceId);
  if (!workspaceId) return '请选择工作区';

  const prompt = readText(input?.prompt);
  if (!prompt) return '请填写竞速题目';
  if (prompt.length > RACE_PROMPT_MAX) return '题目不能超过 8000 个字符';

  const rawAgents = Array.isArray(input?.agents) ? input.agents : [];
  const usableAgents = rawAgents.filter(
    (agent): agent is RaceAgentDraft => isRecord(agent) && Boolean(readText(agent.agentKind))
  );
  if (usableAgents.length < RACE_MIN_AGENTS) return '请至少选择 2 个 Agent';
  if (usableAgents.length > RACE_MAX_AGENTS) return '最多选择 4 个 Agent';

  const seen = new Set<string>();
  for (const agent of usableAgents) {
    const key = raceComboKey({
      agentKind: readText(agent.agentKind).toLowerCase(),
      model: readText(agent.model),
      effort: readText(agent.effort),
      permissionMode: readText(agent.permissionMode) || RACE_DEFAULT_PERMISSION_MODE
    });
    if (seen.has(key)) return '同一 Agent 组合不能重复';
    seen.add(key);
  }

  return '';
}

export function buildRaceRequest(input: {
  workspaceId: string;
  prompt: string;
  agents: RaceAgentDraft[];
}): RaceRequest {
  const rawAgents = Array.isArray(input?.agents) ? input.agents : [];
  return {
    workspaceId: readText(input?.workspaceId),
    prompt: readText(input?.prompt),
    agents: rawAgents.map((agent) => {
      const model = readText(agent?.model);
      const effort = readText(agent?.effort);
      const permissionMode = readText(agent?.permissionMode) || RACE_DEFAULT_PERMISSION_MODE;
      const draft: RaceAgentDraft = {
        agentKind: readText(agent?.agentKind)
      };
      if (model) draft.model = model;
      if (effort) draft.effort = effort;
      draft.permissionMode = permissionMode;
      return draft;
    })
  };
}

export function summarizeRaceResult(result: RaceResult): string {
  const safe = isRecord(result) ? (result as RaceResult) : {};
  const rawItems = Array.isArray(safe.items) ? safe.items : [];
  const items = rawItems.filter((item): item is RaceResultItem => isRecord(item));

  let success = 0;
  let failed = 0;
  if (items.length > 0) {
    for (const item of items) {
      if (readText(item.error)) {
        failed += 1;
      } else {
        success += 1;
      }
    }
  } else if (typeof safe.count === 'number' && Number.isFinite(safe.count) && safe.count > 0) {
    success = Math.floor(safe.count);
  }

  let summary: string;
  if (success <= 0) {
    summary = '竞速未启动';
  } else if (failed > 0) {
    summary = `已启动 ${success} 个竞速 Worker，${failed} 个启动失败`;
  } else {
    summary = `已启动 ${success} 个竞速 Worker`;
  }

  const runId = readText(isRecord(safe.run) ? safe.run.id : '');
  return runId ? `${summary}（${runId}）` : summary;
}

export function raceErrorMessage(error: unknown): string {
  if (typeof error === 'string') {
    const trimmed = error.trim();
    return trimmed || RACE_ERROR_FALLBACK;
  }
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    if (trimmed) return trimmed;
  }
  if (isRecord(error)) {
    const candidates: unknown[] = [
      error.error,
      error.message,
      isRecord(error.payload) ? error.payload.error : undefined,
      isRecord(error.payload) ? error.payload.message : undefined,
      isRecord(error.data) ? error.data.error : undefined
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
  }
  return RACE_ERROR_FALLBACK;
}
