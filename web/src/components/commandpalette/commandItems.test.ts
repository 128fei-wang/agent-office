import { describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '../../api/types';
import { statusLabel } from '../../utils/format';
import { buildCommandItems, filterCommandItems, MAX_COMMAND_ITEMS } from './commandItems';

describe('buildCommandItems', () => {
  it('生成运行与操作分组，保留 actions 顺序并补齐默认字段', () => {
    const runs: RunSummary[] = [
      { id: 'run-1', objective: '  修复   登录\n页面  ', status: 'running' },
      { id: 'run-2', objective: '', status: 'paused' }
    ];
    const actions = [
      {
        id: 'action:new',
        label: '新建运行',
        keywords: [' new ', 'xinjian', 'new'],
        hint: ' ⌘N ',
        run: vi.fn()
      },
      {
        id: 'action:mailbox',
        label: '打开邮箱',
        group: '导航',
        disabled: true,
        run: vi.fn()
      },
      {
        id: 'action:review',
        label: '打开审查面板',
        group: '导航',
        run: vi.fn()
      }
    ];

    const items = buildCommandItems(runs, actions, 'run-2');

    expect(items.map((item) => item.id)).toEqual([
      'run:run-1',
      'run:run-2',
      'action:new',
      'action:mailbox',
      'action:review'
    ]);
    expect(items.map((item) => item.group)).toEqual(['运行', '运行', '操作', '导航', '导航']);
    expect(items[0]).toMatchObject({
      label: '修复 登录 页面',
      kind: 'run',
      runId: 'run-1',
      disabled: false
    });
    expect(items[0].hint).toBeUndefined();
    expect(items[1]).toMatchObject({ label: '未命名运行', hint: '当前' });
    expect(items[2]).toMatchObject({
      label: '新建运行',
      hint: '⌘N',
      kind: 'action',
      disabled: false
    });
    expect(items[2].keywords).toEqual(['new', 'xinjian']);
    expect(items[2].action).toBe(actions[0]);
    expect(items[3].disabled).toBe(true);
  });

  it('空 runs 不生成运行分组，长 objective 会截断', () => {
    const action = { id: 'action:refresh', label: '刷新', run: vi.fn() };
    const emptyItems = buildCommandItems([], [action]);
    expect(emptyItems.map((item) => item.id)).toEqual(['action:refresh']);
    expect(emptyItems.some((item) => item.kind === 'run')).toBe(false);

    const items = buildCommandItems(
      [{ id: 'run-long', objective: '很长的运行标题'.repeat(30) }],
      []
    );
    expect(items[0].label.endsWith('…')).toBe(true);
    expect(items[0].label.length).toBeLessThanOrEqual(80);
  });

  it('最多输出 50 条并优先保留 actions，避免大 runs 列表阻塞', () => {
    const manyRuns: RunSummary[] = Array.from({ length: 80 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const actions = Array.from({ length: 3 }, (_, index) => ({
      id: `action:${index}`,
      label: `操作 ${index}`,
      run: vi.fn()
    }));

    const items = buildCommandItems(manyRuns, actions);

    expect(items).toHaveLength(MAX_COMMAND_ITEMS);
    expect(items.filter((item) => item.kind === 'run')).toHaveLength(47);
    expect(items.slice(-3).map((item) => item.id)).toEqual(['action:0', 'action:1', 'action:2']);
    expect(items[0].id).toBe('run:run-0');
    expect(items[46].id).toBe('run:run-46');
  });

  it('运行 keywords 包含中文状态标签并保留英文原值', () => {
    const [completedItem] = buildCommandItems([
      { id: 'run-completed', objective: '完成的任务', status: 'completed' }
    ]);
    expect(completedItem.keywords).toContain(statusLabel('completed'));
    expect(completedItem.keywords).toContain('已完成');
    expect(completedItem.keywords).toContain('completed');

    const [doneItem] = buildCommandItems([{ id: 'run-done', objective: '任务', status: 'done' }]);
    expect(doneItem.keywords).toContain(statusLabel('done'));
    expect(doneItem.keywords).toContain('done');

    const [failedItem] = buildCommandItems([
      { id: 'run-failed', objective: '失败的任务', status: 'failed' }
    ]);
    expect(failedItem.keywords).toContain(statusLabel('failed'));
    expect(failedItem.keywords).toContain('失败');
    expect(failedItem.keywords).toContain('failed');

    const [runningItem] = buildCommandItems([
      { id: 'run-running', objective: '进行中的任务', status: 'running' }
    ]);
    expect(runningItem.keywords).toContain(statusLabel('running'));
    expect(runningItem.keywords).toContain('运行中');
    expect(runningItem.keywords).toContain('running');
  });

  it('运行 status 缺失或为空时 keywords 不包含「未知」', () => {
    const items = buildCommandItems([
      { id: 'run-no-status', objective: '无状态任务' },
      { id: 'run-empty-status', objective: '空状态任务', status: '' },
      { id: 'run-space-status', objective: '空白状态任务', status: '   ' }
    ]);

    for (const item of items) {
      expect(item.keywords).not.toContain('未知');
    }
  });

  it('不传 runLimit 时 60 条 runs 仍按默认容量截断，保留 actions', () => {
    const runs: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const actions = Array.from({ length: 2 }, (_, index) => ({
      id: `action:${index}`,
      label: `操作 ${index}`,
      run: vi.fn()
    }));

    const items = buildCommandItems(runs, actions);

    expect(items).toHaveLength(MAX_COMMAND_ITEMS);
    expect(items.filter((item) => item.kind === 'run')).toHaveLength(48);
    expect(items[47].id).toBe('run:run-47');
    expect(items.slice(-2).map((item) => item.id)).toEqual(['action:0', 'action:1']);
  });

  it('传入 runLimit 时按数量生成运行条目且不做 50 条总上限截断', () => {
    const runs: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const actions = Array.from({ length: 3 }, (_, index) => ({
      id: `action:${index}`,
      label: `操作 ${index}`,
      run: vi.fn()
    }));

    const items = buildCommandItems(runs, actions, undefined, { runLimit: 60 });

    expect(items).toHaveLength(63);
    expect(items.filter((item) => item.kind === 'run')).toHaveLength(60);
    expect(items[59].id).toBe('run:run-59');
    expect(items.slice(-3).map((item) => item.id)).toEqual(['action:0', 'action:1', 'action:2']);
  });

  it('runLimit 限制运行条目数量并处理负数、小数边界', () => {
    const runs: RunSummary[] = Array.from({ length: 10 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const action = { id: 'action:refresh', label: '刷新', run: vi.fn() };

    const limited = buildCommandItems(runs, [action], undefined, { runLimit: 5 });
    expect(limited.filter((item) => item.kind === 'run')).toHaveLength(5);
    expect(limited.map((item) => item.id)).toEqual([
      'run:run-0',
      'run:run-1',
      'run:run-2',
      'run:run-3',
      'run:run-4',
      'action:refresh'
    ]);

    const negative = buildCommandItems(runs, [action], undefined, { runLimit: -3 });
    expect(negative.filter((item) => item.kind === 'run')).toHaveLength(0);
    expect(negative.map((item) => item.id)).toEqual(['action:refresh']);

    const fraction = buildCommandItems(runs, [], undefined, { runLimit: 1.9 });
    expect(fraction.filter((item) => item.kind === 'run')).toHaveLength(1);
    expect(fraction[0].id).toBe('run:run-0');

    const nonFinite = buildCommandItems(
      Array.from({ length: 60 }, (_, index) => ({
        id: `run-${index}`,
        objective: `运行 ${index}`
      })),
      [action],
      undefined,
      { runLimit: Number.NaN }
    );
    expect(nonFinite).toHaveLength(MAX_COMMAND_ITEMS);
    expect(nonFinite[0].id).toBe('run:run-0');
    expect(nonFinite.slice(-1).map((item) => item.id)).toEqual(['action:refresh']);
  });

  it('actions 超过上限时只保留前 50 条且不破坏原数组顺序', () => {
    const actions = Array.from({ length: 60 }, (_, index) => ({
      id: `action:${index}`,
      label: `操作 ${index}`,
      run: vi.fn()
    }));

    const items = buildCommandItems([{ id: 'run-1', objective: '不应挤出操作' }], actions);

    expect(items).toHaveLength(MAX_COMMAND_ITEMS);
    expect(items.every((item) => item.kind === 'action')).toBe(true);
    expect(items[0].id).toBe('action:0');
    expect(items[49].id).toBe('action:49');
    expect(actions).toHaveLength(60);
  });
});

describe('filterCommandItems', () => {
  const actions = [
    {
      id: 'action:new',
      label: '新建运行',
      keywords: ['new', 'xinjian'],
      run: vi.fn()
    },
    {
      id: 'action:mailbox',
      label: '打开邮箱',
      keywords: ['Inbox'],
      run: vi.fn()
    },
    {
      id: 'action:workbench',
      label: '打开 Workbench',
      keywords: ['WB'],
      run: vi.fn()
    }
  ];
  const runs: RunSummary[] = [
    { id: 'run-alpha', objective: '修复登录页面', workspaceName: 'Office Web' },
    { id: 'run-beta', objective: '验收移动端布局' }
  ];

  it('空 query 返回全部项目，并尊重显式 limit', () => {
    const items = buildCommandItems(runs, actions);

    expect(filterCommandItems(items, '')).toHaveLength(5);
    expect(filterCommandItems(items, '   ')).toHaveLength(5);
    expect(filterCommandItems(items, '', 2)).toHaveLength(2);
    expect(filterCommandItems(items, '', 0)).toEqual([]);
  });

  it('大小写不敏感、trim 后按 label、keywords、id 匹配', () => {
    const items = buildCommandItems(runs, actions);

    expect(filterCommandItems(items, '  workbench  ').map((item) => item.id)).toEqual([
      'action:workbench'
    ]);
    expect(filterCommandItems(items, 'INBOX').map((item) => item.id)).toEqual(['action:mailbox']);
    expect(filterCommandItems(items, 'xinjian').map((item) => item.id)).toEqual(['action:new']);
    expect(filterCommandItems(items, '移动端').map((item) => item.id)).toEqual(['run:run-beta']);
    expect(filterCommandItems(items, 'RUN-ALPHA').map((item) => item.id)).toEqual([
      'run:run-alpha'
    ]);
  });

  it('可按中文状态标签搜索运行项', () => {
    const statusRuns: RunSummary[] = [
      { id: 'run-completed', objective: '部署任务', status: 'completed' },
      { id: 'run-failed', objective: '发布任务', status: 'failed' },
      { id: 'run-running', objective: '构建任务', status: 'running' },
      { id: 'run-waiting', objective: '审核任务', status: 'waiting_approval' }
    ];
    const items = buildCommandItems(statusRuns, []);

    expect(filterCommandItems(items, statusLabel('completed')).map((item) => item.id)).toEqual([
      'run:run-completed'
    ]);
    expect(filterCommandItems(items, '已完成').map((item) => item.id)).toEqual([
      'run:run-completed'
    ]);
    expect(filterCommandItems(items, '失败').map((item) => item.id)).toEqual(['run:run-failed']);
    expect(filterCommandItems(items, '运行中').map((item) => item.id)).toEqual(['run:run-running']);
    expect(filterCommandItems(items, '等待审批').map((item) => item.id)).toEqual([
      'run:run-waiting'
    ]);
  });

  it('多 token 使用 AND 语义，可跨 id、label 与 keywords 匹配', () => {
    const items = buildCommandItems(runs, actions);

    expect(filterCommandItems(items, 'new 新建').map((item) => item.id)).toEqual(['action:new']);
    expect(filterCommandItems(items, 'run office').map((item) => item.id)).toEqual([
      'run:run-alpha'
    ]);
    expect(filterCommandItems(items, 'workbench 不存在')).toEqual([]);
  });

  it('空 query 保持原顺序，不因命令优先排序改变结果', () => {
    const items = buildCommandItems(runs, actions);

    expect(filterCommandItems(items, '').map((item) => item.id)).toEqual([
      'run:run-alpha',
      'run:run-beta',
      'action:new',
      'action:mailbox',
      'action:workbench'
    ]);
  });

  it('查询同时命中命令与运行时，精确与前缀匹配的命令排在运行之前', () => {
    const queryRuns: RunSummary[] = [
      { id: 'run-new', objective: '新建运行后的收尾' },
      { id: 'run-clear', objective: '清除最近使用记录' }
    ];
    const queryActions = [
      { id: 'action:new', label: '新建运行', keywords: ['new'], run: vi.fn() },
      { id: 'action:new-exact', label: '新建', run: vi.fn() },
      { id: 'action:clear', label: '清除最近使用命令', run: vi.fn() }
    ];
    const items = buildCommandItems(queryRuns, queryActions);

    expect(filterCommandItems(items, '新建').map((item) => item.id)).toEqual([
      'action:new-exact',
      'action:new',
      'run:run-new'
    ]);
    expect(filterCommandItems(items, '清除最近使用').map((item) => item.id)).toEqual([
      'action:clear',
      'run:run-clear'
    ]);
  });

  it('大量运行命中时匹配的命令不被 50 条上限截断且排在最前', () => {
    const manyRuns: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `Task 运行 ${index}`
    }));
    const folderAction = {
      id: 'action:task-folder',
      label: '多仓 Task Folder',
      keywords: ['task', 'folder'],
      run: vi.fn()
    };
    const items = buildCommandItems(manyRuns, [folderAction], undefined, { runLimit: 60 });

    const results = filterCommandItems(items, 'T');
    expect(results).toHaveLength(MAX_COMMAND_ITEMS);
    expect(results[0].id).toBe('action:task-folder');
    expect(results.slice(1).map((item) => item.id)).toEqual(
      Array.from({ length: 49 }, (_, index) => `run:run-${index}`)
    );

    const lowerResults = filterCommandItems(items, 't');
    expect(lowerResults[0].id).toBe('action:task-folder');
    expect(lowerResults).toHaveLength(MAX_COMMAND_ITEMS);

    const exactResults = filterCommandItems(items, '多仓 Task Folder');
    expect(exactResults.map((item) => item.id)).toEqual(['action:task-folder']);
  });

  it('仅命中 keywords 的命令在大量运行命中时仍保留并排在运行之前', () => {
    const manyRuns: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `wb 任务 ${index}`
    }));
    const workbenchAction = {
      id: 'action:workbench',
      label: '打开 Workbench',
      keywords: ['WB'],
      run: vi.fn()
    };
    const items = buildCommandItems(manyRuns, [workbenchAction], undefined, { runLimit: 60 });

    const results = filterCommandItems(items, 'wb');
    expect(results).toHaveLength(MAX_COMMAND_ITEMS);
    expect(results[0].id).toBe('action:workbench');
    expect(results.filter((item) => item.id === 'action:workbench')).toHaveLength(1);

    const actionOnly = buildCommandItems([], [workbenchAction]);
    expect(filterCommandItems(actionOnly, 'wb').map((item) => item.id)).toEqual([
      'action:workbench'
    ]);
  });

  it('所有 token 出现在命令 label 中时优先于运行，仅命中运行则保持相对顺序', () => {
    const runItems: RunSummary[] = [
      { id: 'run-b', objective: 'T200-5 第二项' },
      { id: 'run-a', objective: 'T200-5 第一项' },
      { id: 'run-wb', objective: '打开 Workbench 配置' }
    ];
    const openAction = { id: 'action:open', label: '打开 Workbench', run: vi.fn() };
    const items = buildCommandItems(runItems, [openAction]);

    expect(filterCommandItems(items, 'workbench 打开').map((item) => item.id)).toEqual([
      'action:open',
      'run:run-wb'
    ]);
    expect(filterCommandItems(items, 'T200-5').map((item) => item.id)).toEqual([
      'run:run-b',
      'run:run-a'
    ]);
  });

  it('无匹配项返回空数组，不修改输入数组', () => {
    const items = buildCommandItems(runs, actions);
    const before = items.map((item) => item.id);

    expect(filterCommandItems(items, '完全不存在')).toEqual([]);
    expect(filterCommandItems(items, '新建')).toHaveLength(1);
    expect(items.map((item) => item.id)).toEqual(before);
    expect(filterCommandItems(items, '', 500)).toHaveLength(5);
  });
});
