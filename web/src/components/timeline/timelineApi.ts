import { request } from '../../api/client';
import type { TimelineSessionSummary } from '../../api/types';
import type {
  TimelineExportFormat,
  TimelineReceiptEvent,
  TimelineReceiptPayload,
  TimelineReceiptResponse
} from './timelineUtils';

export interface TimelineRenameResponse {
  ok?: boolean;
  session: TimelineSessionSummary;
}

export interface TimelineDeleteResponse {
  ok?: boolean;
  deleted?: string;
}

export interface TimelineExportResponse {
  ok?: boolean;
  format?: TimelineExportFormat;
  content: string;
}

export async function renameTimelineSession(
  sessionId: string,
  title: string
): Promise<TimelineSessionSummary> {
  const response = await request<TimelineRenameResponse>(
    `/timeline/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'PATCH',
      body: { title },
      timeoutMs: 15000
    }
  );
  if (!response.session) {
    throw new Error('重命名响应缺少会话数据');
  }
  return response.session;
}

export async function deleteTimelineSession(sessionId: string): Promise<void> {
  await request<TimelineDeleteResponse>(`/timeline/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    timeoutMs: 15000
  });
}

export async function exportTimelineSession(
  sessionId: string,
  format: TimelineExportFormat
): Promise<{ format: TimelineExportFormat; content: string }> {
  const response = await request<TimelineExportResponse>(
    `/timeline/sessions/${encodeURIComponent(sessionId)}/export?format=${encodeURIComponent(
      format
    )}`,
    { timeoutMs: 20000 }
  );
  if (typeof response.content !== 'string') {
    throw new Error('导出响应缺少内容');
  }
  return {
    format: response.format === 'json' ? 'json' : format,
    content: response.content
  };
}

export async function recordTimelineReceipt(
  sessionId: string,
  event: TimelineReceiptEvent,
  payload: TimelineReceiptPayload
): Promise<TimelineReceiptResponse> {
  return request<TimelineReceiptResponse>(
    `/timeline/sessions/${encodeURIComponent(sessionId)}/receipt`,
    {
      method: 'POST',
      body: { event, ...payload },
      timeoutMs: 15000
    }
  );
}
