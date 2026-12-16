/**
 * Needs You 收件箱的数据归集与计数。
 *
 * 接入方式：上层直接调用 `collectAttention(transcript)` 获取分组数据，并用
 * `countAttention(items)` 做顶部去重计数。后端当前 Gate 仅写入 `open` /
 * `resolved`，这里会保守排除常见终态与已有 resolution 的记录；等待 Worker
 * 若已关联 open Gate，仍保留在等待区块展示，但计数不重复。
 */
import type { Dispatch, Gate, Transcript, Worker } from '../../api/types';

export interface AttentionItems {
  openGates: Gate[];
  waitingWorkers: Worker[];
  failedDispatches: Dispatch[];
}

const OPEN_GATE_TERMINAL_STATUSES = new Set([
  'resolved',
  'rejected',
  'cancelled',
  'canceled',
  'closed',
  'expired',
  'approved',
  'declined',
  'denied',
  'dismissed',
  'answered',
  'failed',
  'completed',
  'done',
  'timed_out',
  'timeout',
  'superseded',
  'revoked'
]);

const WORKER_TERMINAL_STATUSES = new Set([
  'completed',
  'failed',
  'error',
  'stopped',
  'superseded',
  'cancelled',
  'canceled',
  'released',
  'archived',
  'done'
]);

const FAILED_WORKER_STATUSES = new Set(['failed', 'error']);

const STOPPABLE_WORKER_STATUSES = new Set([
  'starting',
  'running',
  'waiting',
  'waiting_human',
  'waiting_input',
  'waiting_approval'
]);

const STOPPED_CODE_RUN_STATUSES = new Set([
  ...WORKER_TERMINAL_STATUSES,
  'waiting_approval',
  'killed'
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasResolution(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  return value !== null && value !== undefined && String(value).trim().length > 0;
}

function isGateRecord(value: unknown): value is Gate {
  return isRecord(value) && trimmedString(value.id).length > 0;
}

function isWorkerRecord(value: unknown): value is Worker {
  return isRecord(value) && trimmedString(value.id).length > 0;
}

function normalizedStatus(value: unknown): string {
  return trimmedString(value).toLowerCase();
}

function isOpenGate(gate: Gate): boolean {
  if (hasResolution(gate.resolution)) return false;
  return !OPEN_GATE_TERMINAL_STATUSES.has(normalizedStatus(gate.status));
}

function gateTimestamp(value: unknown): number {
  const raw = trimmedString(value);
  if (!raw) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function collectOpenGates(value: unknown): Gate[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const rows: Array<{ gate: Gate; index: number; time: number }> = [];

  value.forEach((raw, index) => {
    if (!isGateRecord(raw) || !isOpenGate(raw)) return;
    const id = raw.id.trim();
    if (seen.has(id)) return;
    seen.add(id);
    const gate = raw.id === id ? raw : { ...raw, id };
    rows.push({ gate, index, time: gateTimestamp(gate.createdAt) });
  });

  rows.sort((left, right) => {
    if (left.time !== right.time) return left.time - right.time;
    return left.index - right.index;
  });

  return rows.map((row) => row.gate);
}

function mergeWorkers(rawDispatches: unknown, rawWorkers: unknown): Worker[] {
  const dispatchesById = new Map<string, Worker>();
  if (Array.isArray(rawDispatches)) {
    for (const raw of rawDispatches) {
      if (!isWorkerRecord(raw)) continue;
      const id = raw.id.trim();
      dispatchesById.set(id, raw.id === id ? raw : { ...raw, id });
    }
  }

  const order: string[] = [];
  const workersById = new Map<string, Worker>();
  if (Array.isArray(rawWorkers)) {
    for (const raw of rawWorkers) {
      if (!isWorkerRecord(raw)) continue;
      const id = raw.id.trim();
      const worker = raw.id === id ? raw : { ...raw, id };
      if (!workersById.has(id)) order.push(id);
      const base = dispatchesById.get(id);
      workersById.set(id, base ? { ...base, ...worker } : worker);
    }
  }

  for (const [id, dispatch] of dispatchesById.entries()) {
    if (workersById.has(id)) continue;
    order.push(id);
    workersById.set(id, dispatch);
  }

  return order
    .map((id) => workersById.get(id))
    .filter((worker): worker is Worker => Boolean(worker));
}

function isWaitingOnHuman(worker: Worker): boolean {
  if (!isRecord(worker.observation)) return false;
  return worker.observation.waitingOnHuman === true;
}

function isTerminalWorker(worker: Worker): boolean {
  return WORKER_TERMINAL_STATUSES.has(normalizedStatus(worker.status));
}

function isFailedWorker(worker: Worker): boolean {
  return FAILED_WORKER_STATUSES.has(normalizedStatus(worker.status));
}

function isLocalWorker(worker: Worker): boolean {
  const environment = normalizedStatus(worker.environment);
  if (environment && environment !== 'local') return false;
  const hostId = normalizedStatus(worker.hostId);
  if (hostId && hostId !== 'local') return false;
  const transport = normalizedStatus(worker.transport);
  if (transport && transport !== 'local') return false;
  return ![worker.remoteHostId, worker.remoteJobId, worker.remoteRunId, worker.remoteStatus].some(
    (value) => trimmedString(value).length > 0
  );
}

function isTopLevelWorker(worker: Worker): boolean {
  if (trimmedString(worker.parentDispatchId)) return false;
  const depth = Number(worker.depth);
  if (Number.isFinite(depth) && depth > 0) return false;
  const lineage = isRecord(worker.lineage) ? worker.lineage : null;
  return lineage?.isChild !== true;
}

function uniqueById<T extends { id: string }>(rows: unknown): T[] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const result: T[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.id !== 'string') continue;
    const id = row.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(row as unknown as T);
  }
  return result;
}

/**
 * 找出等待中的 Worker 对应的 open Gate。优先使用 observation.gateId，
 * 其次回退到 gate.dispatchId === worker.id。
 */
export function findLinkedOpenGate(worker: Worker, openGates: Gate[]): Gate | undefined {
  const observation = isRecord(worker.observation) ? worker.observation : null;
  const observationGateId = trimmedString(observation?.gateId);
  if (observationGateId) {
    const byId = openGates.find((gate) => trimmedString(gate.id) === observationGateId);
    if (byId) return byId;
  }

  const workerId = trimmedString(worker.id);
  if (!workerId) return undefined;
  return openGates.find((gate) => trimmedString(gate.dispatchId) === workerId);
}

/**
 * 判断等待人工的 Worker 是否适合展示“停止 Worker”。
 *
 * 采用保守策略：仅明确活跃、本地、顶层、非终态且观察结果仍为等待人工的
 * Worker 可停止；远程、子线程、已释放/移除或 Code Run 已进入终态/待审态的
 * 记录不展示停止入口。
 */
export function isStoppableWaitingWorker(worker: Worker): boolean {
  if (!isRecord(worker) || !trimmedString(worker.id)) return false;
  if (!isWaitingOnHuman(worker) || isTerminalWorker(worker)) return false;
  if (!STOPPABLE_WORKER_STATUSES.has(normalizedStatus(worker.status))) return false;
  if (!isLocalWorker(worker) || !isTopLevelWorker(worker)) return false;
  if (
    worker.removed ||
    worker.released ||
    trimmedString(worker.releasedAt) ||
    worker.abandoned ||
    worker.fenced
  ) {
    return false;
  }
  const codeRunStatus = normalizedStatus(worker.codeRunStatus);
  return !codeRunStatus || !STOPPED_CODE_RUN_STATUSES.has(codeRunStatus);
}

/**
 * 从 transcript 归集待人工处理事项。缺失、null 或非数组字段安全返回空。
 *
 * - openGates：未解决且无 resolution 的 Gate，按 createdAt 升序，缺失/非法时间置后。
 * - waitingWorkers：dispatches 与 workers 合并去重后，observation.waitingOnHuman === true
 *   且非终态的 Worker；即使关联 open Gate 也保留展示。
 * - failedDispatches：status 为 failed/error 的 Worker/Dispatch，保留源顺序并去重。
 */
export function collectAttention(transcript: Transcript | null): AttentionItems {
  if (!isRecord(transcript)) {
    return { openGates: [], waitingWorkers: [], failedDispatches: [] };
  }

  const mergedWorkers = mergeWorkers(transcript.dispatches, transcript.workers);

  return {
    openGates: collectOpenGates(transcript.gates),
    waitingWorkers: mergedWorkers.filter(
      (worker) => isWaitingOnHuman(worker) && !isTerminalWorker(worker)
    ),
    failedDispatches: mergedWorkers.filter(isFailedWorker)
  };
}

/**
 * 统计唯一需要人工处理的事项数：
 * open Gate 数 + 未关联 open Gate 的等待 Worker 数 + failed/error 状态的 Worker 数。
 * 已关联 open Gate 的等待 Worker 只计一次，避免顶部汇总与区块数量互相矛盾。
 */
export function countAttention(items: AttentionItems): number {
  const source: Record<string, unknown> = isRecord(items) ? items : {};
  const openGates = uniqueById<Gate>(source.openGates);
  const waitingWorkers = uniqueById<Worker>(source.waitingWorkers);
  const failedDispatches = uniqueById<Dispatch>(source.failedDispatches);
  const waitingWithoutGate = waitingWorkers.filter(
    (worker) => !findLinkedOpenGate(worker, openGates)
  ).length;
  return openGates.length + waitingWithoutGate + failedDispatches.length;
}
