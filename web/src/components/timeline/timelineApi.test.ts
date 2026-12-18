import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineSessionSummary } from '../../api/types';
import {
  deleteTimelineSession,
  exportTimelineSession,
  recordTimelineReceipt,
  renameTimelineSession
} from './timelineApi';

const requestMock = vi.hoisted(() => vi.fn());

vi.mock('../../api/client', () => ({
  request: requestMock
}));

const session: TimelineSessionSummary = {
  id: 'sess/with space',
  title: '登录回跳'
};

beforeEach(() => {
  requestMock.mockReset();
});

describe('timelineApi', () => {
  it('renames and deletes sessions through the shared request client', async () => {
    requestMock.mockResolvedValueOnce({ ok: true, session });
    await expect(renameTimelineSession('sess/with space', '新标题')).resolves.toEqual(session);
    expect(requestMock).toHaveBeenNthCalledWith(1, '/timeline/sessions/sess%2Fwith%20space', {
      method: 'PATCH',
      body: { title: '新标题' },
      timeoutMs: 15000
    });

    requestMock.mockResolvedValueOnce({ ok: true, deleted: 'sess/with space' });
    await expect(deleteTimelineSession('sess/with space')).resolves.toBeUndefined();
    expect(requestMock).toHaveBeenNthCalledWith(2, '/timeline/sessions/sess%2Fwith%20space', {
      method: 'DELETE',
      timeoutMs: 15000
    });
  });

  it('exports and records receipts with expected contracts', async () => {
    requestMock.mockResolvedValueOnce({
      ok: true,
      format: 'json',
      content: '{"session":{}}'
    });
    await expect(exportTimelineSession('sess-1', 'json')).resolves.toEqual({
      format: 'json',
      content: '{"session":{}}'
    });
    expect(requestMock).toHaveBeenNthCalledWith(1, '/timeline/sessions/sess-1/export?format=json', {
      timeoutMs: 20000
    });

    requestMock.mockResolvedValueOnce({
      ok: true,
      node: { id: 'm1', type: 'outbound', status: 'delivered' }
    });
    await expect(
      recordTimelineReceipt('sess-1', 'delivered', { messageId: 'm1' })
    ).resolves.toEqual({
      ok: true,
      node: { id: 'm1', type: 'outbound', status: 'delivered' }
    });
    expect(requestMock).toHaveBeenNthCalledWith(2, '/timeline/sessions/sess-1/receipt', {
      method: 'POST',
      body: { event: 'delivered', messageId: 'm1' },
      timeoutMs: 15000
    });
  });

  it('rejects malformed export responses', async () => {
    requestMock.mockResolvedValueOnce({ ok: true, format: 'markdown', content: null });
    await expect(exportTimelineSession('sess-1', 'markdown')).rejects.toThrow('导出响应缺少内容');
    requestMock.mockResolvedValueOnce({ ok: true });
    await expect(renameTimelineSession('sess-1', '标题')).rejects.toThrow('重命名响应缺少会话数据');
  });
});
