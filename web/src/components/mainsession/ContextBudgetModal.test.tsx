import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentContextSettingsResponse } from '../../api/types';
import { ContextBudgetModal } from './ContextBudgetModal';

const apiMocks = vi.hoisted(() => ({
  getContextSettings: vi.fn(),
  setContextSettings: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function defaultSettings(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    budgetTokens: 32000,
    handoffBudgetTokens: 16000,
    warnRatio: 0.75,
    criticalRatio: 0.92,
    ...overrides
  };
}

function renderModal(overrides: Partial<React.ComponentProps<typeof ContextBudgetModal>> = {}) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const props: React.ComponentProps<typeof ContextBudgetModal> = {
    open: true,
    onClose,
    onSaved,
    ...overrides
  };
  return { ...render(<ContextBudgetModal {...props} />), props, onClose, onSaved };
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.getContextSettings.mockResolvedValue({
    ok: true,
    settings: defaultSettings()
  });
  apiMocks.setContextSettings.mockImplementation(async (settings) => ({
    ok: true,
    settings: { version: 1, ...settings }
  }));
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('ContextBudgetModal', () => {
  it('打开时加载并填充表单，加载中显示 loading', async () => {
    const pending = deferred<AgentContextSettingsResponse>();
    apiMocks.getContextSettings.mockReturnValue(pending.promise);
    renderModal();

    expect(screen.getByTestId('context-budget-loading')).toHaveTextContent('正在读取预算设置…');
    expect(screen.getByTestId('context-budget-modal')).toBeInTheDocument();

    await act(async () => {
      pending.resolve({ ok: true, settings: defaultSettings() });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.queryByTestId('context-budget-loading')).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000);
    expect(screen.getByTestId('context-budget-handoff')).toHaveValue(16000);
    expect(screen.getByTestId('context-budget-warn')).toHaveValue(0.75);
    expect(screen.getByTestId('context-budget-critical')).toHaveValue(0.92);
  });

  it('预设按钮点击填入预算 tokens', async () => {
    renderModal();
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));
    const tokens = screen.getByTestId('context-budget-tokens');
    for (const preset of [16000, 32000, 64000, 128000, 200000]) {
      expect(screen.getByTestId(`context-budget-preset-${preset}`)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId('context-budget-preset-64000'));
    expect(tokens).toHaveValue(64000);
    fireEvent.click(screen.getByTestId('context-budget-preset-200000'));
    expect(tokens).toHaveValue(200000);
  });

  it('保存成功调用 setContextSettings，回调 onSaved 并关闭', async () => {
    const { onSaved, onClose } = renderModal();
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));

    fireEvent.change(screen.getByTestId('context-budget-tokens'), {
      target: { value: '64000' }
    });
    fireEvent.change(screen.getByTestId('context-budget-handoff'), {
      target: { value: '12000' }
    });
    fireEvent.change(screen.getByTestId('context-budget-warn'), {
      target: { value: '0.6' }
    });
    fireEvent.change(screen.getByTestId('context-budget-critical'), {
      target: { value: '0.85' }
    });
    fireEvent.click(screen.getByTestId('context-budget-save'));

    await waitFor(() =>
      expect(apiMocks.setContextSettings).toHaveBeenCalledWith({
        budgetTokens: 64000,
        handoffBudgetTokens: 12000,
        warnRatio: 0.6,
        criticalRatio: 0.85
      })
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onSaved).toHaveBeenCalledWith({
      version: 1,
      budgetTokens: 64000,
      handoffBudgetTokens: 12000,
      warnRatio: 0.6,
      criticalRatio: 0.85
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('前端校验失败提示「不合法」且不发送请求', async () => {
    renderModal();
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));

    fireEvent.change(screen.getByTestId('context-budget-tokens'), {
      target: { value: '100' }
    });
    fireEvent.click(screen.getByTestId('context-budget-save'));
    let error = screen.getByTestId('context-budget-error');
    expect(error).toHaveTextContent('不合法');
    expect(error.parentElement).toHaveAttribute('role', 'alert');
    expect(apiMocks.setContextSettings).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('context-budget-tokens'), {
      target: { value: '32000' }
    });
    fireEvent.change(screen.getByTestId('context-budget-warn'), {
      target: { value: '0.9' }
    });
    fireEvent.change(screen.getByTestId('context-budget-critical'), {
      target: { value: '0.85' }
    });
    fireEvent.click(screen.getByTestId('context-budget-save'));
    error = screen.getByTestId('context-budget-error');
    expect(error).toHaveTextContent('不合法');
    expect(apiMocks.setContextSettings).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('context-budget-warn'), {
      target: { value: '0.5' }
    });
    fireEvent.change(screen.getByTestId('context-budget-critical'), {
      target: { value: '1.2' }
    });
    fireEvent.click(screen.getByTestId('context-budget-save'));
    expect(screen.getByTestId('context-budget-error')).toHaveTextContent('不合法');
    expect(apiMocks.setContextSettings).not.toHaveBeenCalled();
  });

  it('保存 API 失败显示「保存失败，请重试」且不调用 onSaved', async () => {
    apiMocks.setContextSettings.mockRejectedValue(new Error('network down'));
    const { onSaved } = renderModal();
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));
    fireEvent.click(screen.getByTestId('context-budget-save'));
    const error = await screen.findByTestId('context-budget-error');
    expect(error).toHaveTextContent('保存失败，请重试');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('加载失败显示「设置加载失败」并支持重试', async () => {
    apiMocks.getContextSettings
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true, settings: defaultSettings() });
    renderModal();
    const error = await screen.findByTestId('context-budget-error');
    expect(error).toHaveTextContent('设置加载失败');
    const retry = screen.getByTestId('context-budget-retry');
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));
    expect(apiMocks.getContextSettings).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('context-budget-error')).not.toBeInTheDocument();
  });

  it('取消按钮调用 onClose', async () => {
    const { onClose } = renderModal();
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));
    fireEvent.click(screen.getByTestId('context-budget-cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('open=false 时不渲染', () => {
    render(<ContextBudgetModal open={false} onClose={vi.fn()} />);
    expect(screen.queryByTestId('context-budget-modal')).not.toBeInTheDocument();
  });
});
