import type { Transcript } from '../../api/types';

export interface CodeRunOption {
  codeRunId: string;
  label: string;
  branch: string;
  status: string;
}

export function collectCodeRunOptions(transcript: Transcript | null): CodeRunOption[] {
  if (!transcript) return [];
  const rows: Array<Record<string, unknown>> = [
    ...(transcript.dispatches || []),
    ...(transcript.workers || [])
  ];
  const byId = new Map<string, CodeRunOption>();
  for (const row of rows) {
    const codeRunId = String(row.codeRunId || '').trim();
    if (!codeRunId) continue;
    const label =
      String(row.agentName || row.id || '').trim() || `Code run ${codeRunId.slice(0, 8)}`;
    const branch = String(row.branch || '').trim();
    const status = String(row.codeRunStatus || row.status || '').trim();
    const existing = byId.get(codeRunId);
    byId.set(codeRunId, {
      codeRunId,
      label: existing?.label || label,
      branch: existing?.branch || branch,
      status: status || existing?.status || ''
    });
  }
  const runCodeRunId = String(transcript.run?.codeRunId || '').trim();
  if (runCodeRunId && !byId.has(runCodeRunId)) {
    byId.set(runCodeRunId, {
      codeRunId: runCodeRunId,
      label: String(transcript.run?.objective || '当前运行').trim() || '当前运行',
      branch: String(transcript.run?.branch || '').trim(),
      status: String(transcript.run?.status || '').trim()
    });
  }
  return Array.from(byId.values());
}
