import { describe, expect, it } from 'vitest';
import {
  agentNameById,
  agentStatusLabel,
  formatTaskTime,
  inviteStatusLabel,
  pendingAckTasks,
  sortTasksDesc,
  taskStatusLabel,
  tunnelDisplayUrl,
  tunnelProviderLabel,
  tunnelStatusLabel,
  validateTaskDraft,
  type ExternalAgentInfo,
  type ExternalAgentTask,
  type ExternalTunnelStatus
} from './externalAgentsUtils';

function makeTunnel(overrides: Partial<ExternalTunnelStatus> = {}): ExternalTunnelStatus {
  return {
    running: false,
    url: '',
    port: 8790,
    available: true,
    ...overrides
  };
}

function makeTask(overrides: Partial<ExternalAgentTask> = {}): ExternalAgentTask {
  return {
    id: 'task-1',
    agentId: 'agent-1',
    title: '任务',
    prompt: '说明',
    status: 'queued',
    createdAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  };
}

function makeAgent(overrides: Partial<ExternalAgentInfo> = {}): ExternalAgentInfo {
  return {
    id: 'agent-1',
    name: '朋友的 Agent',
    status: 'online',
    ...overrides
  };
}

describe('externalAgentsUtils labels', () => {
  it('maps task statuses and passes unknown values through', () => {
    expect(taskStatusLabel('queued')).toBe('排队中');
    expect(taskStatusLabel('running')).toBe('执行中');
    expect(taskStatusLabel('completed')).toBe('已完成');
    expect(taskStatusLabel('failed')).toBe('失败');
    expect(taskStatusLabel('paused')).toBe('paused');
    expect(taskStatusLabel('')).toBe('');
  });

  it('maps agent statuses and passes unknown values through', () => {
    expect(agentStatusLabel('online')).toBe('在线');
    expect(agentStatusLabel('offline')).toBe('离线');
    expect(agentStatusLabel('unknown')).toBe('unknown');
  });

  it('maps invite statuses and passes unknown values through', () => {
    expect(inviteStatusLabel('pending')).toBe('等待接入');
    expect(inviteStatusLabel('claimed')).toBe('已接入');
    expect(inviteStatusLabel('expired')).toBe('已过期');
    expect(inviteStatusLabel('revoked')).toBe('已撤销');
    expect(inviteStatusLabel('other')).toBe('other');
  });
});

describe('tunnel helpers', () => {
  it('labels tunnel status as 未开启 when missing or stopped', () => {
    expect(tunnelStatusLabel()).toBe('未开启');
    expect(tunnelStatusLabel(null)).toBe('未开启');
    expect(tunnelStatusLabel(makeTunnel())).toBe('未开启');
    expect(
      tunnelStatusLabel(makeTunnel({ running: false, url: 'https://x.trycloudflare.com' }))
    ).toBe('未开启');
  });

  it('labels tunnel status as 已开启 when running', () => {
    expect(
      tunnelStatusLabel(makeTunnel({ running: true, url: 'https://x.trycloudflare.com' }))
    ).toBe('已开启');
  });

  it('returns the tunnel url only while running', () => {
    expect(tunnelDisplayUrl()).toBe('');
    expect(tunnelDisplayUrl(null)).toBe('');
    expect(
      tunnelDisplayUrl(makeTunnel({ running: false, url: 'https://x.trycloudflare.com' }))
    ).toBe('');
    expect(
      tunnelDisplayUrl(makeTunnel({ running: true, url: 'https://x.trycloudflare.com' }))
    ).toBe('https://x.trycloudflare.com');
  });

  it('maps tunnel providers to display labels and ignores unknown or empty values', () => {
    expect(tunnelProviderLabel('cloudflared')).toBe('cloudflared');
    expect(tunnelProviderLabel('localhost_run')).toBe('localhost.run');
    expect(tunnelProviderLabel('ngrok')).toBe('');
    expect(tunnelProviderLabel('')).toBe('');
    expect(tunnelProviderLabel('   ')).toBe('');
    expect(tunnelProviderLabel(null)).toBe('');
    expect(tunnelProviderLabel(undefined)).toBe('');
  });

  it('accepts legacy tunnel payloads without a provider field', () => {
    const legacy: ExternalTunnelStatus = {
      running: true,
      url: 'https://x.trycloudflare.com',
      port: 8790,
      available: true
    };
    expect(legacy.provider).toBeUndefined();
    expect(tunnelStatusLabel(legacy)).toBe('已开启');
    expect(tunnelDisplayUrl(legacy)).toBe('https://x.trycloudflare.com');
    expect(tunnelProviderLabel(legacy.provider)).toBe('');
  });
});

describe('validateTaskDraft', () => {
  it('requires an agent id', () => {
    expect(validateTaskDraft({ agentId: '', title: '', prompt: '做事' })).toBe('请选择外部 Agent');
    expect(validateTaskDraft({ agentId: '   ', title: '', prompt: '做事' })).toBe(
      '请选择外部 Agent'
    );
  });

  it('requires a non-blank prompt', () => {
    expect(validateTaskDraft({ agentId: 'agent-1', title: '', prompt: '' })).toBe(
      '任务说明不能为空'
    );
    expect(validateTaskDraft({ agentId: 'agent-1', title: '', prompt: ' \n\t ' })).toBe(
      '任务说明不能为空'
    );
  });

  it('limits the prompt to 8000 characters', () => {
    expect(validateTaskDraft({ agentId: 'agent-1', title: '', prompt: 'a'.repeat(8000) })).toBe('');
    expect(validateTaskDraft({ agentId: 'agent-1', title: '', prompt: 'a'.repeat(8001) })).toBe(
      '任务说明不能超过 8000 字'
    );
  });

  it('limits the title to 120 characters', () => {
    expect(validateTaskDraft({ agentId: 'agent-1', title: 'a'.repeat(120), prompt: '做事' })).toBe(
      ''
    );
    expect(validateTaskDraft({ agentId: 'agent-1', title: 'a'.repeat(121), prompt: '做事' })).toBe(
      '任务标题不能超过 120 字'
    );
  });

  it('accepts a valid draft', () => {
    expect(
      validateTaskDraft({ agentId: 'agent-1', title: '写一首诗', prompt: '写一首秋天的诗' })
    ).toBe('');
  });
});

describe('sortTasksDesc', () => {
  it('sorts by createdAt descending without mutating the input', () => {
    const early = makeTask({ id: 'task-early', createdAt: '2026-12-20T09:00:00.000Z' });
    const late = makeTask({ id: 'task-late', createdAt: '2026-12-20T12:00:00.000Z' });
    const middle = makeTask({ id: 'task-middle', createdAt: '2026-12-20T10:00:00.000Z' });
    const input = [early, late, middle];

    expect(sortTasksDesc(input).map((task) => task.id)).toEqual([
      'task-late',
      'task-middle',
      'task-early'
    ]);
    expect(input.map((task) => task.id)).toEqual(['task-early', 'task-late', 'task-middle']);
  });

  it('breaks createdAt ties by id ascending', () => {
    const sameTime = '2026-12-20T10:00:00.000Z';
    const tasks = [
      makeTask({ id: 'task-c', createdAt: sameTime }),
      makeTask({ id: 'task-a', createdAt: sameTime }),
      makeTask({ id: 'task-b', createdAt: sameTime })
    ];
    expect(sortTasksDesc(tasks).map((task) => task.id)).toEqual(['task-a', 'task-b', 'task-c']);
  });

  it('handles an empty list', () => {
    expect(sortTasksDesc([])).toEqual([]);
  });
});

describe('pendingAckTasks', () => {
  it('keeps only unacknowledged completed/failed tasks sorted newest first', () => {
    const tasks = [
      makeTask({
        id: 'queued',
        status: 'queued',
        createdAt: '2026-12-20T12:00:00.000Z'
      }),
      makeTask({
        id: 'running',
        status: 'running',
        createdAt: '2026-12-20T11:30:00.000Z'
      }),
      makeTask({
        id: 'done-old',
        status: 'completed',
        createdAt: '2026-12-20T09:00:00.000Z'
      }),
      makeTask({
        id: 'failed-new',
        status: 'failed',
        createdAt: '2026-12-20T11:00:00.000Z'
      }),
      makeTask({
        id: 'done-acked',
        status: 'completed',
        createdAt: '2026-12-20T12:30:00.000Z',
        acknowledgedAt: '2026-12-20T12:35:00.000Z'
      }),
      makeTask({
        id: 'failed-acked',
        status: 'failed',
        createdAt: '2026-12-20T12:40:00.000Z',
        acknowledgedAt: '2026-12-20T12:45:00.000Z'
      })
    ];

    expect(pendingAckTasks(tasks).map((task) => task.id)).toEqual(['failed-new', 'done-old']);
  });

  it('treats blank acknowledgedAt as unacknowledged and sorts ties by id', () => {
    const sameTime = '2026-12-20T10:00:00.000Z';
    const tasks = [
      makeTask({ id: 'task-b', status: 'completed', createdAt: sameTime, acknowledgedAt: '   ' }),
      makeTask({ id: 'task-a', status: 'failed', createdAt: sameTime, acknowledgedAt: '' }),
      makeTask({ id: 'task-c', status: 'completed', createdAt: sameTime, acknowledgedAt: 'x' })
    ];
    expect(pendingAckTasks(tasks).map((task) => task.id)).toEqual(['task-a', 'task-b']);
  });
});

describe('agentNameById', () => {
  it('returns the matching agent name', () => {
    const agents = [
      makeAgent({ id: 'agent-1', name: '小助手' }),
      makeAgent({ id: 'agent-2', name: '另一个 Agent' })
    ];
    expect(agentNameById(agents, 'agent-2')).toBe('另一个 Agent');
  });

  it('falls back to 未知 Agent for missing or blank names', () => {
    const agents = [makeAgent({ id: 'agent-1', name: '   ' })];
    expect(agentNameById(agents, 'missing')).toBe('未知 Agent');
    expect(agentNameById(agents, 'agent-1')).toBe('未知 Agent');
    expect(agentNameById([], 'agent-1')).toBe('未知 Agent');
  });
});

describe('formatTaskTime', () => {
  it('returns an empty string for empty values', () => {
    expect(formatTaskTime('')).toBe('');
    expect(formatTaskTime('   ')).toBe('');
    expect(formatTaskTime(undefined)).toBe('');
    expect(formatTaskTime(null)).toBe('');
  });

  it('formats ISO timestamps as YYYY-MM-DD HH:mm', () => {
    expect(formatTaskTime('2026-12-20T10:05:30.000Z')).toBe('2026-12-20 10:05');
    expect(formatTaskTime('2026-01-02 03:04:05')).toBe('2026-01-02 03:04');
    expect(formatTaskTime('2026-01-02')).toBe('2026-01-02');
  });
});
