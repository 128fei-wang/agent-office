import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotsBoard } from './BotsBoard';
import {
  BOTS_FILTER_STORAGE_KEY,
  draftFromBot,
  emptyBotDraft,
  type BotDraft,
  type BotEditorComponentProps,
  type BotRecord,
  type BotRunRow,
  type BotTemplate
} from './botsUtils';

const apiMocks = vi.hoisted(() => ({
  listBots: vi.fn(),
  listWorkspaces: vi.fn(),
  listAutomations: vi.fn(),
  listBotRuns: vi.fn(),
  createBot: vi.fn(),
  updateBot: vi.fn(),
  disableBot: vi.fn(),
  enableBot: vi.fn(),
  deleteBot: vi.fn(),
  writeBotMemory: vi.fn(),
  bindBotAutomation: vi.fn(),
  unbindBotAutomation: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

const templates: BotTemplate[] = [
  {
    id: 'fix-ci',
    name: '修 CI',
    description: '修复 CI 失败',
    purpose: '定位并修复持续集成失败',
    soul: '# 修 CI SOUL'
  },
  {
    id: 'review',
    name: '审阅',
    description: '审阅 PR 改动',
    purpose: '审阅代码改动',
    soul: '# 审阅 SOUL'
  }
];

const workspaces = [
  { id: 'ws-1', name: '主工作区' },
  { id: 'ws-2', name: '' }
];

const automations = [
  {
    id: 'auto-1',
    name: '每日巡检',
    enabled: true,
    trigger: { type: 'interval', everySeconds: 3600 }
  },
  {
    id: 'auto-2',
    name: 'PR 事件',
    enabled: true,
    trigger: { type: 'webhook' }
  },
  {
    id: 'auto-3',
    name: '发布检查',
    enabled: false,
    trigger: { type: 'webhook' }
  }
];

const botA: BotRecord = {
  id: 'bot-a',
  name: '修 CI 同事',
  avatar: '🛠️',
  purpose: '修复持续集成失败',
  templateId: 'fix-ci',
  workspaceId: 'ws-1',
  agentKind: 'claude',
  model: 'claude-sonnet-5-6',
  permissionMode: 'auto-edits',
  automationIds: ['auto-2', 'missing'],
  soul: '# SOUL A',
  memory: '记忆 A',
  soulFile: '/state/bots/bot-a/SOUL.md',
  memoryFile: '/state/bots/bot-a/MEMORY.md',
  enabled: true,
  disabledAt: '',
  createdAt: '2026-12-17T08:00:00Z',
  updatedAt: '2026-12-17T08:00:00Z'
};

const botB: BotRecord = {
  ...botA,
  id: 'bot-b',
  name: '审阅同事',
  avatar: '',
  purpose: '审阅 PR 改动',
  templateId: 'review',
  agentKind: 'codex',
  model: '',
  permissionMode: 'supervised',
  automationIds: [],
  soul: '',
  memory: '',
  enabled: false,
  disabledAt: '2026-12-17T09:00:00Z'
};

const createdBot: BotRecord = {
  ...botA,
  id: 'bot-new',
  name: '新同事',
  purpose: '新职责',
  templateId: 'review',
  automationIds: []
};

const runA: BotRunRow = {
  id: 'run-1',
  automationId: 'auto-2',
  automationName: 'PR 事件',
  trigger: 'webhook',
  status: 'succeeded',
  actionType: 'create_run',
  result: { ok: true },
  error: '',
  createdAt: new Date(2026, 11, 17, 8, 5).toISOString(),
  finishedAt: new Date(2026, 11, 17, 8, 6).toISOString()
};

const runB: BotRunRow = {
  ...runA,
  id: 'run-2',
  automationId: 'auto-1',
  automationName: '每日巡检',
  trigger: 'interval',
  status: 'failed',
  error: 'boom 失败'
};

let submitDraft: BotDraft | null = null;

function StubEditor(props: BotEditorComponentProps) {
  function currentDraft(): BotDraft {
    if (submitDraft) return submitDraft;
    if (props.bot) return draftFromBot(props.bot);
    return emptyBotDraft(props.templates);
  }
  return (
    <div
      data-testid="stub-editor"
      data-mode={props.mode}
      data-bot-id={props.bot?.id || ''}
      data-open={String(props.open)}
      data-busy={String(Boolean(props.busy))}
    >
      <span data-testid="stub-error">{props.error || ''}</span>
      <span data-testid="stub-context">
        {props.templates.map((template) => template.id).join(',')}|
        {props.workspaces.map((workspace) => workspace.id).join(',')}|
        {props.automations.map((automation) => automation.id).join(',')}
      </span>
      <button type="button" data-testid="stub-close" onClick={props.onClose}>
        关闭
      </button>
      <button
        type="button"
        data-testid="stub-submit"
        onClick={() => {
          void props.onSubmit(currentDraft());
        }}
      >
        提交
      </button>
      <button
        type="button"
        data-testid="stub-memory-append"
        onClick={() => {
          void props.onWriteMemory?.('append', '追加记忆');
        }}
      >
        追加
      </button>
      <button
        type="button"
        data-testid="stub-memory-overwrite"
        onClick={() => {
          void props.onWriteMemory?.('overwrite', '覆盖记忆');
        }}
      >
        覆盖
      </button>
      <button
        type="button"
        data-testid="stub-bind"
        onClick={() => {
          void props.onBindAutomation?.('auto-3');
        }}
      >
        绑定
      </button>
      <button
        type="button"
        data-testid="stub-unbind"
        onClick={() => {
          void props.onUnbindAutomation?.('auto-1');
        }}
      >
        解绑
      </button>
    </div>
  );
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) ?? null) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    }
  };
}

beforeEach(() => {
  submitDraft = null;
  vi.stubGlobal('localStorage', createMemoryStorage());
  apiMocks.listBots.mockResolvedValue({ bots: [botA, botB], templates });
  apiMocks.listWorkspaces.mockResolvedValue({ workspaces });
  apiMocks.listAutomations.mockResolvedValue({ automations });
  apiMocks.listBotRuns.mockResolvedValue({ runs: [runA, runB] });
  apiMocks.createBot.mockResolvedValue({ bot: createdBot });
  apiMocks.updateBot.mockResolvedValue({ bot: botA });
  apiMocks.disableBot.mockResolvedValue({
    bot: { ...botA, enabled: false, disabledAt: '2026-12-17T10:00:00Z' }
  });
  apiMocks.enableBot.mockResolvedValue({ bot: { ...botA, enabled: true, disabledAt: '' } });
  apiMocks.deleteBot.mockResolvedValue({ ok: true, deleted: botA.id });
  apiMocks.writeBotMemory.mockResolvedValue({
    bot: { ...botA, memory: '记忆 A\n追加记忆' }
  });
  apiMocks.bindBotAutomation.mockResolvedValue({
    bot: { ...botA, automationIds: ['auto-2', 'auto-3'] }
  });
  apiMocks.unbindBotAutomation.mockResolvedValue({
    bot: { ...botA, automationIds: [] }
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  if (typeof window !== 'undefined' && window.localStorage) window.localStorage.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('BotsBoard', () => {
  it('renders nothing when closed and does not load data', () => {
    const view = render(<BotsBoard open={false} onClose={vi.fn()} editorComponent={StubEditor} />);
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMocks.listBots).not.toHaveBeenCalled();
    expect(apiMocks.listWorkspaces).not.toHaveBeenCalled();
    expect(apiMocks.listAutomations).not.toHaveBeenCalled();
  });

  it('loads bots, workspaces and automations, then shows the board and empty selection', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const dialog = screen.getByRole('dialog', { name: 'AI 同事' });
    expect(dialog).toHaveAttribute('data-testid', 'bots-board');
    expect(dialog).toHaveClass('ao-bots-dialog');
    expect(screen.getByText('从模板创建 AI 同事，绑定自动化并一键对话')).toBeInTheDocument();

    const cards = await screen.findAllByTestId('bot-card');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('修 CI 同事');
    expect(cards[0]).toHaveTextContent('修 CI');
    expect(cards[0]).toHaveTextContent('PR 事件');
    expect(cards[1]).toHaveTextContent('审阅同事');
    expect(screen.getByTestId('bots-counts')).toHaveTextContent('共 2 位 · 启用 1 · 停用 1');
    expect(screen.getByTestId('bots-empty')).toHaveTextContent('选择一位同事查看详情');

    expect(apiMocks.listBots).toHaveBeenCalledTimes(1);
    expect(apiMocks.listWorkspaces).toHaveBeenCalledTimes(1);
    expect(apiMocks.listAutomations).toHaveBeenCalledTimes(1);
    expect(apiMocks.listBotRuns).not.toHaveBeenCalled();
  });

  it('shows a load error, degrades optional lists, and recovers on refresh', async () => {
    apiMocks.listBots.mockRejectedValueOnce(
      Object.assign(new Error('加载同事失败'), { code: 'bots_unavailable', status: 503 })
    );
    apiMocks.listWorkspaces.mockRejectedValueOnce(new Error('ws down'));
    apiMocks.listAutomations.mockRejectedValueOnce(new Error('auto down'));
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);

    const alert = await screen.findByTestId('bots-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('加载同事失败');
    expect(screen.queryByTestId('bot-card')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('bots-refresh'));
    expect(await screen.findAllByTestId('bot-card')).toHaveLength(2);
    await waitFor(() => expect(screen.queryByTestId('bots-error')).not.toBeInTheDocument());
    expect(apiMocks.listBots).toHaveBeenCalledTimes(2);
    expect(apiMocks.listWorkspaces).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAutomations).toHaveBeenCalledTimes(2);
  });

  it('degrades workspaces and automations to empty lists without failing the board', async () => {
    apiMocks.listWorkspaces.mockRejectedValueOnce(new Error('ws down'));
    apiMocks.listAutomations.mockRejectedValueOnce(new Error('auto down'));
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    expect(screen.queryByTestId('bots-error')).not.toBeInTheDocument();
    fireEvent.click(cards[0]);
    expect(await screen.findByTestId('bot-detail-automations')).toHaveTextContent('未绑定自动化');
  });

  it('shows the empty state and opens create from it', async () => {
    apiMocks.listBots.mockResolvedValue({ bots: [], templates });
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const empty = await screen.findByTestId('bots-empty');
    expect(empty).toHaveTextContent('还没有 AI 同事，点击「新建同事」开始');
    expect(screen.getByTestId('bots-counts')).toHaveTextContent('共 0 位 · 启用 0 · 停用 0');
    const create = screen.getByTestId('bots-empty-create');
    expect(create).toBeEnabled();
    fireEvent.click(create);
    const editor = screen.getByTestId('stub-editor');
    expect(editor).toHaveAttribute('data-mode', 'create');
    expect(editor).toHaveAttribute('data-open', 'true');
  });

  it('disables create and edit when no editorComponent is supplied', async () => {
    render(<BotsBoard open onClose={vi.fn()} />);
    const cards = await screen.findAllByTestId('bot-card');
    expect(screen.getByTestId('bots-create')).toBeDisabled();
    fireEvent.click(cards[0]);
    const detail = await screen.findByTestId('bot-detail');
    expect(screen.getByTestId('bot-detail-edit')).toBeDisabled();
    expect(screen.getByTestId('bot-detail-chat')).toBeDisabled();
    expect(detail).toBeInTheDocument();
  });

  it('selects a bot, renders details, soul, memory, bindings and runs', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} onStartChat={vi.fn()} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);

    const detail = await screen.findByTestId('bot-detail');
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('修 CI 同事');
    expect(detail).toHaveTextContent('修复持续集成失败');
    expect(detail).toHaveTextContent('修 CI');
    expect(detail).toHaveTextContent('Claude Code');
    expect(detail).toHaveTextContent('claude-sonnet-5-6');
    expect(detail).toHaveTextContent('自动改文件');
    expect(screen.getByTestId('bot-soul')).toHaveTextContent('# SOUL A');
    expect(screen.getByTestId('bot-memory')).toHaveTextContent('记忆 A');
    const bindings = screen.getByTestId('bot-detail-automations');
    expect(bindings).toHaveTextContent('PR 事件');
    expect(bindings).toHaveTextContent('Webhook 触发');

    expect(apiMocks.listBotRuns).toHaveBeenCalledWith('bot-a');
    const runs = await screen.findAllByTestId('bot-run');
    expect(runs).toHaveLength(2);
    expect(runs[0]).toHaveAttribute('data-status', 'succeeded');
    expect(runs[0]).toHaveAttribute('data-tone', 'ok');
    expect(runs[0]).toHaveTextContent('成功');
    expect(runs[0]).toHaveTextContent('12-17 08:05');
    expect(runs[0]).toHaveTextContent('PR 事件');
    expect(runs[1]).toHaveAttribute('data-tone', 'danger');
    expect(runs[1]).toHaveTextContent('失败');
    expect(runs[1]).toHaveTextContent('每日巡检');
    expect(runs[1]).toHaveTextContent('boom 失败');
  });

  it('shows empty placeholders for a disabled bot with no soul, memory, automations or runs', async () => {
    apiMocks.listBotRuns.mockResolvedValue({ runs: [] });
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} onStartChat={vi.fn()} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[1]);

    expect(await screen.findByTestId('bot-detail')).toHaveTextContent('审阅 PR 改动');
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('审阅同事');
    expect(screen.getByTestId('bot-soul')).toHaveTextContent('（空）');
    expect(screen.getByTestId('bot-memory')).toHaveTextContent('（空）');
    expect(screen.getByTestId('bot-detail-automations')).toHaveTextContent('未绑定自动化');
    expect(screen.getByTestId('bot-detail-chat')).toBeDisabled();
    expect(screen.getByTestId('bot-detail-toggle')).toHaveTextContent('启用');
    expect(await screen.findByText('暂无运行记录')).toBeInTheDocument();
  });

  it('shows run errors without blocking the rest of the detail panel', async () => {
    apiMocks.listBotRuns
      .mockResolvedValueOnce({ runs: [] })
      .mockRejectedValueOnce(new Error('运行记录加载失败'));
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[1]);
    expect(await screen.findByText('暂无运行记录')).toBeInTheDocument();

    fireEvent.click(cards[0]);
    const runsError = await screen.findByTestId('bot-runs-error');
    expect(runsError).toHaveAttribute('role', 'alert');
    expect(runsError).toHaveTextContent('运行记录加载失败');
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('修 CI 同事');
    expect(screen.getByTestId('bot-detail-toggle')).toBeEnabled();
  });

  it('filters cards by search query and status', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    await screen.findAllByTestId('bot-card');
    const search = screen.getByTestId('bots-search');

    fireEvent.change(search, { target: { value: 'review' } });
    expect(screen.getAllByTestId('bot-card')).toHaveLength(1);
    expect(screen.getByTestId('bot-card')).toHaveAttribute('data-bot-id', 'bot-b');

    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getAllByTestId('bot-card')).toHaveLength(2);

    fireEvent.click(screen.getByTestId('bot-filter-disabled'));
    expect(screen.getByTestId('bot-filter-disabled')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByTestId('bot-card')).toHaveLength(1);
    expect(screen.getByTestId('bot-card')).toHaveAttribute('data-bot-id', 'bot-b');

    fireEvent.click(screen.getByTestId('bot-filter-enabled'));
    expect(screen.getAllByTestId('bot-card')).toHaveLength(1);
    expect(screen.getByTestId('bot-card')).toHaveAttribute('data-bot-id', 'bot-a');

    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.queryByTestId('bot-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('bots-list-empty')).toHaveTextContent('没有匹配的同事');

    fireEvent.click(screen.getByTestId('bot-filter-all'));
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getAllByTestId('bot-card')).toHaveLength(2);
    expect(screen.getByTestId('bots-counts')).toHaveTextContent('共 2 位 · 启用 1 · 停用 1');
  });

  it('restores saved search and status filters from localStorage on open', async () => {
    apiMocks.listBots.mockResolvedValueOnce({
      bots: [botA, { ...botB, enabled: true, disabledAt: '' }],
      templates
    });
    window.localStorage.setItem(
      BOTS_FILTER_STORAGE_KEY,
      JSON.stringify({ query: 'review', status: 'enabled' })
    );
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);

    const cards = await screen.findAllByTestId('bot-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-bot-id', 'bot-b');
    expect(screen.getByTestId('bots-search')).toHaveValue('review');
    expect(screen.getByTestId('bot-filter-enabled')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('bot-filter-all')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('bot-filter-disabled')).toHaveAttribute('aria-pressed', 'false');
    expect(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY)).toBe(
      JSON.stringify({ query: 'review', status: 'enabled' })
    );
  });

  it('persists search and status filter changes to localStorage', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    await screen.findAllByTestId('bot-card');
    const search = screen.getByTestId('bots-search');

    fireEvent.change(search, { target: { value: 'review' } });
    expect(JSON.parse(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY) || '')).toEqual({
      query: 'review',
      status: 'all'
    });

    fireEvent.click(screen.getByTestId('bot-filter-disabled'));
    expect(JSON.parse(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY) || '')).toEqual({
      query: 'review',
      status: 'disabled'
    });
    expect(screen.getByTestId('bot-card')).toHaveAttribute('data-bot-id', 'bot-b');

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('bot-filter-all'));
    expect(JSON.parse(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY) || '')).toEqual({
      query: '',
      status: 'all'
    });
  });

  it('restores the last filters after unmount and remount', async () => {
    const first = render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    await screen.findAllByTestId('bot-card');
    fireEvent.change(screen.getByTestId('bots-search'), { target: { value: 'review' } });
    fireEvent.click(screen.getByTestId('bot-filter-disabled'));
    first.unmount();

    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-bot-id', 'bot-b');
    expect(screen.getByTestId('bots-search')).toHaveValue('review');
    expect(screen.getByTestId('bot-filter-disabled')).toHaveAttribute('aria-pressed', 'true');
  });

  it('restores saved filters when open toggles from false to true without clearing storage', async () => {
    const stored = JSON.stringify({ query: 'review', status: 'disabled' });
    window.localStorage.setItem(BOTS_FILTER_STORAGE_KEY, stored);
    const view = render(<BotsBoard open={false} onClose={vi.fn()} editorComponent={StubEditor} />);
    expect(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY)).toBe(stored);
    expect(apiMocks.listBots).not.toHaveBeenCalled();

    view.rerender(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAttribute('data-bot-id', 'bot-b');
    expect(screen.getByTestId('bots-search')).toHaveValue('review');
    expect(screen.getByTestId('bot-filter-disabled')).toHaveAttribute('aria-pressed', 'true');
  });

  it('falls back to default filters when stored JSON is invalid', async () => {
    window.localStorage.setItem(BOTS_FILTER_STORAGE_KEY, '{not json');
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);

    const cards = await screen.findAllByTestId('bot-card');
    expect(cards).toHaveLength(2);
    expect(screen.getByTestId('bots-search')).toHaveValue('');
    expect(screen.getByTestId('bot-filter-all')).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem(BOTS_FILTER_STORAGE_KEY)).toBe(
      JSON.stringify({ query: '', status: 'all' })
    );
  });

  it('creates a bot through the injected editor, prepends it, selects it and loads runs', async () => {
    apiMocks.listBotRuns.mockResolvedValue({ runs: [] });
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} onStartChat={vi.fn()} />);
    await screen.findAllByTestId('bot-card');

    fireEvent.click(screen.getByTestId('bots-create'));
    const editor = screen.getByTestId('stub-editor');
    expect(editor).toHaveAttribute('data-mode', 'create');
    expect(editor).toHaveAttribute('data-bot-id', '');
    expect(screen.getByTestId('stub-context')).toHaveTextContent('fix-ci,review');
    expect(screen.getByTestId('stub-context')).toHaveTextContent('ws-1,ws-2');
    expect(screen.getByTestId('stub-context')).toHaveTextContent('auto-1,auto-2,auto-3');
    expect(screen.queryByTestId('bot-card')).not.toBeInTheDocument();

    submitDraft = {
      ...emptyBotDraft(templates, 'review'),
      name: '新同事',
      purpose: '新职责'
    };
    fireEvent.click(screen.getByTestId('stub-submit'));
    await waitFor(() => expect(apiMocks.createBot).toHaveBeenCalledWith(submitDraft));
    await waitFor(() => expect(screen.queryByTestId('stub-editor')).not.toBeInTheDocument());

    const cards = screen.getAllByTestId('bot-card');
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveAttribute('data-bot-id', 'bot-new');
    expect(cards[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('新同事');
    expect(apiMocks.listBotRuns).toHaveBeenCalledWith('bot-new');
    expect(screen.getByTestId('bots-counts')).toHaveTextContent('共 3 位 · 启用 2 · 停用 1');
  });

  it('edits a bot, replaces it, closes the editor and handles onClose', async () => {
    const updatedA: BotRecord = { ...botA, name: '修 CI 同事 v2', soul: '# 新 SOUL' };
    apiMocks.updateBot.mockResolvedValue({ bot: updatedA });
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    await screen.findByTestId('bot-detail');

    fireEvent.click(screen.getByTestId('bot-detail-edit'));
    const editor = screen.getByTestId('stub-editor');
    expect(editor).toHaveAttribute('data-mode', 'edit');
    expect(editor).toHaveAttribute('data-bot-id', 'bot-a');
    fireEvent.click(screen.getByTestId('stub-close'));
    expect(screen.queryByTestId('stub-editor')).not.toBeInTheDocument();
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('修 CI 同事');

    fireEvent.click(screen.getByTestId('bot-detail-edit'));
    submitDraft = { ...draftFromBot(botA), name: '修 CI 同事 v2', soul: '# 新 SOUL' };
    fireEvent.click(screen.getByTestId('stub-submit'));
    await waitFor(() => expect(apiMocks.updateBot).toHaveBeenCalledWith('bot-a', submitDraft));
    await waitFor(() => expect(screen.queryByTestId('stub-editor')).not.toBeInTheDocument());
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('修 CI 同事 v2');
    expect(screen.getByTestId('bot-soul')).toHaveTextContent('# 新 SOUL');
    expect(screen.getAllByTestId('bot-card')[0]).toHaveTextContent('修 CI 同事 v2');
  });

  it('surfaces editor API errors and keeps the editor open', async () => {
    apiMocks.createBot.mockRejectedValueOnce(
      Object.assign(new Error('名称重复'), { code: 'bad_name', status: 400 })
    );
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    await screen.findAllByTestId('bot-card');
    fireEvent.click(screen.getByTestId('bots-create'));
    submitDraft = { ...emptyBotDraft(templates), name: '重复', purpose: '职责' };
    fireEvent.click(screen.getByTestId('stub-submit'));
    await waitFor(() => expect(screen.getByTestId('stub-error')).toHaveTextContent('名称重复'));
    expect(screen.getByTestId('stub-editor')).toBeInTheDocument();
    expect(apiMocks.createBot).toHaveBeenCalledTimes(1);

    apiMocks.createBot.mockRejectedValueOnce({ code: 'unknown' });
    fireEvent.click(screen.getByTestId('stub-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('stub-error')).toHaveTextContent('操作失败，请重试')
    );
    expect(screen.getByTestId('stub-editor')).toBeInTheDocument();
  });

  it('writes memory through the editor API and replaces the bot', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    fireEvent.click(await screen.findByTestId('bot-detail-edit'));

    fireEvent.click(screen.getByTestId('stub-memory-append'));
    await waitFor(() =>
      expect(apiMocks.writeBotMemory).toHaveBeenCalledWith('bot-a', {
        mode: 'append',
        content: '追加记忆'
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('stub-editor')).toHaveAttribute('data-busy', 'false')
    );

    fireEvent.click(screen.getByTestId('stub-memory-overwrite'));
    await waitFor(() =>
      expect(apiMocks.writeBotMemory).toHaveBeenCalledWith('bot-a', {
        mode: 'overwrite',
        content: '覆盖记忆'
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('stub-editor')).toHaveAttribute('data-busy', 'false')
    );
    expect(apiMocks.writeBotMemory).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('stub-close'));
    expect(screen.getByTestId('bot-memory')).toHaveTextContent('记忆 A');
  });

  it('surfaces memory write failures to the editor', async () => {
    apiMocks.writeBotMemory.mockRejectedValueOnce(new Error('记忆太大'));
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    fireEvent.click(await screen.findByTestId('bot-detail-edit'));
    fireEvent.click(screen.getByTestId('stub-memory-append'));
    await waitFor(() => expect(screen.getByTestId('stub-error')).toHaveTextContent('记忆太大'));
    expect(screen.getByTestId('stub-editor')).toBeInTheDocument();
  });

  it('binds and unbinds automations through the editor API', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    fireEvent.click(await screen.findByTestId('bot-detail-edit'));

    fireEvent.click(screen.getByTestId('stub-bind'));
    await waitFor(() => expect(apiMocks.bindBotAutomation).toHaveBeenCalledWith('bot-a', 'auto-3'));
    await waitFor(() =>
      expect(screen.getByTestId('stub-editor')).toHaveAttribute('data-busy', 'false')
    );

    fireEvent.click(screen.getByTestId('stub-unbind'));
    await waitFor(() =>
      expect(apiMocks.unbindBotAutomation).toHaveBeenCalledWith('bot-a', 'auto-1')
    );
    await waitFor(() =>
      expect(screen.getByTestId('stub-editor')).toHaveAttribute('data-busy', 'false')
    );

    fireEvent.click(screen.getByTestId('stub-close'));
    expect(screen.getByTestId('bot-detail-automations')).toHaveTextContent('未绑定自动化');
  });

  it('toggles a bot between disabled and enabled from the detail panel', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} onStartChat={vi.fn()} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    await screen.findByTestId('bot-detail');
    expect(screen.getByTestId('bot-detail-chat')).toBeEnabled();

    fireEvent.click(screen.getByTestId('bot-detail-toggle'));
    await waitFor(() => expect(apiMocks.disableBot).toHaveBeenCalledWith('bot-a'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-detail-status')).toHaveTextContent('已停用')
    );
    expect(screen.getByTestId('bot-detail-toggle')).toHaveTextContent('启用');
    expect(screen.getByTestId('bot-detail-chat')).toBeDisabled();
    expect(screen.getAllByTestId('bot-card')[0]).toHaveClass('is-disabled');

    fireEvent.click(screen.getByTestId('bot-detail-toggle'));
    await waitFor(() => expect(apiMocks.enableBot).toHaveBeenCalledWith('bot-a'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-detail-status')).toHaveTextContent('启用中')
    );
    expect(screen.getByTestId('bot-detail-toggle')).toHaveTextContent('停用');
    expect(screen.getByTestId('bot-detail-chat')).toBeEnabled();
  });

  it('shows toggle failures without changing the bot', async () => {
    apiMocks.disableBot.mockRejectedValueOnce(new Error('无法停用'));
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    fireEvent.click(await screen.findByTestId('bot-detail-toggle'));
    expect(await screen.findByTestId('bot-detail-error')).toHaveTextContent('无法停用');
    expect(screen.getByTestId('bot-detail-status')).toHaveTextContent('启用中');
    expect(screen.getByTestId('bot-detail-toggle')).toBeEnabled();
  });

  it('toggles a bot from the card without selecting it', async () => {
    apiMocks.enableBot.mockResolvedValueOnce({ bot: { ...botB, enabled: true } });
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(within(cards[1]).getByTestId('bot-card-toggle'));
    await waitFor(() => expect(apiMocks.enableBot).toHaveBeenCalledWith('bot-b'));
    expect(screen.getByTestId('bots-empty')).toHaveTextContent('选择一位同事查看详情');
  });

  it('confirms deletion twice, handles failure and removes the bot on success', async () => {
    render(<BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} />);
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    await screen.findByTestId('bot-detail');

    fireEvent.click(screen.getByTestId('bot-detail-delete'));
    expect(screen.getByTestId('bot-delete-confirm')).toHaveTextContent('确认删除');
    expect(screen.getByTestId('bot-delete-cancel')).toHaveTextContent('取消');
    fireEvent.click(screen.getByTestId('bot-delete-cancel'));
    expect(screen.queryByTestId('bot-delete-confirm')).not.toBeInTheDocument();
    expect(apiMocks.deleteBot).not.toHaveBeenCalled();

    apiMocks.deleteBot.mockRejectedValueOnce(new Error('删除失败'));
    fireEvent.click(screen.getByTestId('bot-detail-delete'));
    fireEvent.click(screen.getByTestId('bot-delete-confirm'));
    expect(await screen.findByTestId('bot-detail-error')).toHaveTextContent('删除失败');
    expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('修 CI 同事');
    expect(screen.getByTestId('bot-delete-confirm')).toBeInTheDocument();

    apiMocks.deleteBot.mockResolvedValueOnce({ ok: true, deleted: 'bot-a' });
    fireEvent.click(screen.getByTestId('bot-delete-confirm'));
    await waitFor(() => expect(apiMocks.deleteBot).toHaveBeenCalledWith('bot-a'));
    await waitFor(() => expect(screen.queryByTestId('bot-detail')).not.toBeInTheDocument());
    expect(screen.getAllByTestId('bot-card')).toHaveLength(1);
    expect(screen.getByTestId('bots-empty')).toHaveTextContent('选择一位同事查看详情');
    expect(screen.getByTestId('bots-counts')).toHaveTextContent('共 1 位 · 启用 0 · 停用 1');
  });

  it('starts chat with busy feedback, surfaces errors and respects disabled states', async () => {
    const pending = deferred<void>();
    const onStartChat = vi
      .fn<(bot: BotRecord) => Promise<void>>()
      .mockReturnValueOnce(pending.promise);
    render(
      <BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} onStartChat={onStartChat} />
    );
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(cards[0]);
    const chat = await screen.findByTestId('bot-detail-chat');
    expect(chat).toBeEnabled();

    fireEvent.click(chat);
    expect(onStartChat).toHaveBeenCalledWith(botA);
    await waitFor(() => expect(chat).toBeDisabled());
    await act(async () => {
      pending.resolve();
    });
    await waitFor(() => expect(chat).toBeEnabled());

    onStartChat.mockRejectedValueOnce(new Error('请先为这位同事选择工作区'));
    fireEvent.click(chat);
    expect(await screen.findByTestId('bot-detail-error')).toHaveTextContent(
      '请先为这位同事选择工作区'
    );
    await waitFor(() => expect(chat).toBeEnabled());

    fireEvent.click(cards[1]);
    await waitFor(() =>
      expect(screen.getByTestId('bot-detail-name')).toHaveTextContent('审阅同事')
    );
    expect(screen.getByTestId('bot-detail-chat')).toBeDisabled();
  });

  it('starts chat from the card action without changing selection', async () => {
    const onStartChat = vi.fn().mockResolvedValue(undefined);
    render(
      <BotsBoard open onClose={vi.fn()} editorComponent={StubEditor} onStartChat={onStartChat} />
    );
    const cards = await screen.findAllByTestId('bot-card');
    fireEvent.click(within(cards[0]).getByTestId('bot-card-chat'));
    await waitFor(() => expect(onStartChat).toHaveBeenCalledWith(botA));
    expect(screen.getByTestId('bots-empty')).toHaveTextContent('选择一位同事查看详情');
    expect(within(cards[1]).getByTestId('bot-card-chat')).toBeDisabled();
  });
});
