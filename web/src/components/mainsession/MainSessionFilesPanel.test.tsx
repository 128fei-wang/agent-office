import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSessionDiffResponse,
  AgentSessionFileResponse,
  AgentSessionFilesResponse,
  AgentSessionFileWriteResponse
} from '../../api/types';
import { MainSessionFilesPanel } from './MainSessionFilesPanel';

const apiMocks = vi.hoisted(() => ({
  listAgentSessionFiles: vi.fn(),
  readAgentSessionFile: vi.fn(),
  writeAgentSessionFile: vi.fn(),
  getAgentSessionDiff: vi.fn()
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

const rootEntries = [
  { path: 'src', name: 'src', kind: 'dir' as const },
  { path: 'README.md', name: 'README.md', kind: 'file' as const, size: 16 },
  { path: 'notes.txt', name: 'notes.txt', kind: 'file' as const, size: 8 }
];

const srcEntries = [
  { path: 'src/empty', name: 'empty', kind: 'dir' as const },
  { path: 'src/app.ts', name: 'app.ts', kind: 'file' as const, size: 42 }
];

function makeFilesResponse(
  path: string,
  entries = path === '' ? rootEntries : path === 'src' ? srcEntries : []
): AgentSessionFilesResponse {
  return {
    ok: true,
    sessionId: 'sess-1',
    path,
    entries,
    truncated: false
  };
}

function makeFileResponse(
  path: string,
  content = `content:${path}`,
  overrides: Partial<AgentSessionFileResponse['file']> = {}
): AgentSessionFileResponse {
  return {
    ok: true,
    file: {
      path,
      content,
      size: new TextEncoder().encode(content).length,
      hash: `hash-${path}`,
      language: path.endsWith('.ts') ? 'typescript' : 'markdown',
      ...overrides
    }
  };
}

function makeDiffResponse(overrides: Partial<AgentSessionDiffResponse['diff']> = {}) {
  const patchA = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1,2 @@',
    '-old',
    '+new',
    '+again'
  ].join('\n');
  return {
    ok: true,
    diff: {
      summary: '2 个文件有未提交改动',
      stat: ' src/a.ts | 3 +-',
      patch: patchA,
      truncated: false,
      files: [
        {
          path: 'src/a.ts',
          status: 'M',
          patch: patchA,
          patchTruncated: false
        },
        {
          path: 'src/b.ts',
          status: '??',
          patch: ''
        }
      ],
      ...overrides
    }
  } satisfies AgentSessionDiffResponse;
}

function renderPanel(overrides: Partial<ComponentProps<typeof MainSessionFilesPanel>> = {}) {
  const props: ComponentProps<typeof MainSessionFilesPanel> = {
    open: true,
    sessionId: 'sess-1',
    workspaceName: 'Alpha',
    readOnly: false,
    onClose: vi.fn(),
    onChanged: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<MainSessionFilesPanel {...props} />)
  };
}

async function openFileInEditor(path = 'README.md') {
  fireEvent.click(await screen.findByTestId(`files-entry-${path}`));
  return screen.findByTestId('files-editor');
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.listAgentSessionFiles.mockImplementation((_sessionId: string, path = '') =>
    Promise.resolve(makeFilesResponse(path))
  );
  apiMocks.readAgentSessionFile.mockImplementation((_sessionId: string, path: string) =>
    Promise.resolve(makeFileResponse(path))
  );
  apiMocks.writeAgentSessionFile.mockImplementation(
    (_sessionId: string, body: { path: string; content: string }) =>
      Promise.resolve({
        ok: true,
        file: {
          path: body.path,
          size: new TextEncoder().encode(body.content).length,
          hash: 'hash-saved'
        }
      } satisfies AgentSessionFileWriteResponse)
  );
  apiMocks.getAgentSessionDiff.mockResolvedValue(makeDiffResponse());
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('MainSessionFilesPanel files tab', () => {
  it('open=false 时不渲染且不请求接口', () => {
    const view = renderPanel({ open: false });
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('main-session-files-panel')).not.toBeInTheDocument();
    expect(apiMocks.listAgentSessionFiles).not.toHaveBeenCalled();
    expect(apiMocks.getAgentSessionDiff).not.toHaveBeenCalled();
  });

  it('加载根目录、聚焦关闭按钮、懒加载目录并支持已加载路径搜索', async () => {
    const rootDeferred = deferred<AgentSessionFilesResponse>();
    const srcDeferred = deferred<AgentSessionFilesResponse>();
    apiMocks.listAgentSessionFiles
      .mockReturnValueOnce(rootDeferred.promise)
      .mockReturnValueOnce(srcDeferred.promise);

    renderPanel();

    expect(apiMocks.listAgentSessionFiles).toHaveBeenCalledWith('sess-1', '', 1);
    expect(screen.getByRole('dialog', { name: '文件与改动' })).toHaveAttribute(
      'aria-modal',
      'true'
    );
    expect(screen.getByTestId('main-session-files-panel')).toHaveClass('ao-files-dialog');
    expect(screen.getByTestId('files-panel-close')).toHaveFocus();
    expect(screen.getByTestId('files-tree-loading')).toHaveTextContent('正在加载文件');
    expect(screen.getByText('工作区：Alpha')).toBeInTheDocument();
    expect(screen.getByText('仅搜索已加载的目录')).toBeInTheDocument();

    await act(async () => {
      rootDeferred.resolve(makeFilesResponse(''));
      await Promise.resolve();
    });

    const rootItems = screen.getAllByRole('treeitem');
    expect(rootItems.map((item) => item.getAttribute('data-testid'))).toEqual([
      'files-entry-src',
      'files-entry-notes.txt',
      'files-entry-README.md'
    ]);
    expect(screen.getByTestId('files-entry-src')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('files-entry-src')).toHaveTextContent('▶');
    expect(screen.getByTestId('files-editor-empty')).toHaveTextContent('从左侧选择文件查看或编辑');

    fireEvent.click(screen.getByTestId('files-entry-src'));
    expect(apiMocks.listAgentSessionFiles).toHaveBeenLastCalledWith('sess-1', 'src', 1);
    expect(screen.getByTestId('files-dir-loading-src')).toHaveTextContent('正在加载目录');

    await act(async () => {
      srcDeferred.resolve(makeFilesResponse('src'));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('files-entry-src/app.ts')).toBeInTheDocument();
    expect(screen.getByTestId('files-entry-src')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('files-entry-src')).toHaveTextContent('▼');

    fireEvent.change(screen.getByTestId('files-search'), { target: { value: 'APP' } });
    expect(screen.getByTestId('files-entry-src')).toBeInTheDocument();
    expect(screen.getByTestId('files-entry-src/app.ts')).toBeInTheDocument();
    expect(screen.queryByTestId('files-entry-README.md')).not.toBeInTheDocument();
    expect(screen.queryByTestId('files-entry-notes.txt')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('files-search'), { target: { value: 'missing' } });
    expect(screen.getByTestId('files-tree-empty')).toHaveTextContent('没有匹配的文件');

    fireEvent.change(screen.getByTestId('files-search'), { target: { value: '' } });
    expect(screen.getByTestId('files-entry-README.md')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('files-entry-src'));
    expect(screen.queryByTestId('files-entry-src/app.ts')).not.toBeInTheDocument();
  });

  it('空目录显示空态，truncated 显示条目上限，根目录失败后可重试', async () => {
    apiMocks.listAgentSessionFiles
      .mockRejectedValueOnce(new Error('backend unavailable'))
      .mockResolvedValueOnce({
        ok: true,
        sessionId: 'sess-1',
        path: '',
        entries: [rootEntries[0]],
        truncated: true,
        limit: 1
      } satisfies AgentSessionFilesResponse);

    const first = renderPanel();
    const error = await screen.findByTestId('files-tree-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('加载文件目录失败，请重试');
    expect(error).not.toHaveTextContent('backend unavailable');

    fireEvent.click(screen.getByTestId('files-tree-retry'));
    expect(await screen.findByTestId('files-tree-truncated')).toHaveTextContent(
      '目录条目过多，仅显示前 1 项'
    );
    expect(screen.getByTestId('files-entry-src')).toBeInTheDocument();
    first.unmount();

    apiMocks.listAgentSessionFiles.mockResolvedValueOnce(makeFilesResponse('', []));
    renderPanel();
    expect(await screen.findByTestId('files-tree-empty')).toHaveTextContent('空目录');
  });

  it('子目录加载失败时在树内显示错误并可重试', async () => {
    apiMocks.listAgentSessionFiles
      .mockImplementationOnce((_sessionId: string, path = '') =>
        Promise.resolve(makeFilesResponse(path))
      )
      .mockRejectedValueOnce({ code: 'bad_path', message: 'outside' })
      .mockResolvedValueOnce(makeFilesResponse('src'));

    renderPanel();
    fireEvent.click(await screen.findByTestId('files-entry-src'));

    const error = await screen.findByTestId('files-dir-error-src');
    expect(error).toHaveTextContent('不允许访问工作区之外的路径');
    fireEvent.click(screen.getByTestId('files-dir-retry-src'));
    expect(await screen.findByTestId('files-entry-src/app.ts')).toBeInTheDocument();
  });

  it('加载文件后可编辑、防重复保存、处理 busy/成功回调并用更新后的 hash 继续保存', async () => {
    const firstSave = deferred<AgentSessionFileWriteResponse>();
    apiMocks.writeAgentSessionFile.mockReturnValueOnce(firstSave.promise);
    const { props } = renderPanel();

    const editor = await openFileInEditor('README.md');
    expect(apiMocks.readAgentSessionFile).toHaveBeenCalledWith('sess-1', 'README.md');
    expect(screen.getByTestId('files-editor-path')).toHaveTextContent('README.md');
    expect(screen.getByTestId('files-editor-save')).toBeDisabled();
    expect(screen.queryByTestId('files-editor-dirty')).not.toBeInTheDocument();

    fireEvent.change(editor, { target: { value: 'changed\n' } });
    expect(screen.getByTestId('files-editor-dirty')).toHaveTextContent('未保存');
    const saveButton = screen.getByTestId('files-editor-save');
    expect(saveButton).toBeEnabled();

    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    expect(apiMocks.writeAgentSessionFile).toHaveBeenCalledTimes(1);
    expect(apiMocks.writeAgentSessionFile).toHaveBeenCalledWith('sess-1', {
      path: 'README.md',
      content: 'changed\n',
      expectedHash: 'hash-README.md'
    });
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveAttribute('aria-busy', 'true');
    expect(saveButton).toHaveTextContent('保存中…');

    await act(async () => {
      firstSave.resolve({
        ok: true,
        file: { path: 'README.md', size: 8, hash: 'hash-2' }
      });
      await Promise.resolve();
    });

    expect(await screen.findByTestId('files-editor-success')).toHaveTextContent('已保存');
    expect(screen.queryByTestId('files-editor-dirty')).not.toBeInTheDocument();
    expect(saveButton).toBeDisabled();
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId('files-editor-path').closest('.ao-files-editor-header')
    ).toHaveTextContent('8 B');

    fireEvent.change(editor, { target: { value: 'discard me' } });
    expect(screen.getByTestId('files-editor-dirty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('files-editor-discard'));
    expect(editor).toHaveValue('changed\n');
    expect(screen.queryByTestId('files-editor-dirty')).not.toBeInTheDocument();
    expect(saveButton).toBeDisabled();

    apiMocks.writeAgentSessionFile.mockResolvedValueOnce({
      ok: true,
      file: { path: 'README.md', size: 5, hash: 'hash-3' }
    });
    fireEvent.change(editor, { target: { value: 'final' } });
    expect(fireEvent.keyDown(editor, { key: 's', metaKey: true })).toBe(false);
    await waitFor(() => expect(apiMocks.writeAgentSessionFile).toHaveBeenCalledTimes(2));
    expect(apiMocks.writeAgentSessionFile).toHaveBeenLastCalledWith('sess-1', {
      path: 'README.md',
      content: 'final',
      expectedHash: 'hash-2'
    });
    await screen.findByTestId('files-editor-success');
  });

  it('保存 409 file_changed 保留输入并显示重新加载，确认后载入外部版本', async () => {
    apiMocks.writeAgentSessionFile.mockRejectedValueOnce({
      name: 'ApiError',
      message: 'file_changed (409)：stale',
      code: 'file_changed',
      status: 409,
      payload: { code: 'file_changed' }
    });
    renderPanel();
    const editor = await openFileInEditor('README.md');
    fireEvent.change(editor, { target: { value: 'local draft' } });
    fireEvent.click(screen.getByTestId('files-editor-save'));

    const error = await screen.findByTestId('files-editor-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('文件已被外部修改，请重新加载后再保存');
    expect(editor).toHaveValue('local draft');
    expect(screen.getByTestId('files-editor-dirty')).toBeInTheDocument();
    expect(screen.getByTestId('files-editor-reload')).toBeEnabled();

    fireEvent.click(screen.getByTestId('files-editor-reload'));
    expect(screen.getByTestId('files-unsaved-warning')).toHaveTextContent('重新加载');
    fireEvent.click(screen.getByTestId('files-unsaved-cancel'));
    expect(screen.queryByTestId('files-unsaved-warning')).not.toBeInTheDocument();
    expect(editor).toHaveValue('local draft');

    apiMocks.readAgentSessionFile.mockResolvedValueOnce(
      makeFileResponse('README.md', 'external version', { hash: 'hash-ext' })
    );
    fireEvent.click(screen.getByTestId('files-editor-reload'));
    fireEvent.click(screen.getByTestId('files-unsaved-discard-open'));

    await waitFor(() => expect(screen.getByTestId('files-editor')).toHaveValue('external version'));
    expect(screen.queryByTestId('files-editor-dirty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('files-editor-error')).not.toBeInTheDocument();
  });

  it('未保存时切换文件先内联确认，放弃后才打开目标文件', async () => {
    renderPanel();
    const editor = await openFileInEditor('README.md');
    fireEvent.change(editor, { target: { value: 'draft for README' } });

    fireEvent.click(screen.getByTestId('files-entry-notes.txt'));
    expect(await screen.findByTestId('files-unsaved-warning')).toHaveTextContent('notes.txt');
    expect(apiMocks.readAgentSessionFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('files-unsaved-cancel'));
    expect(screen.queryByTestId('files-unsaved-warning')).not.toBeInTheDocument();
    expect(screen.getByTestId('files-editor')).toHaveValue('draft for README');
    expect(screen.getByTestId('files-editor-path')).toHaveTextContent('README.md');

    fireEvent.click(screen.getByTestId('files-entry-notes.txt'));
    fireEvent.click(screen.getByTestId('files-unsaved-discard-open'));

    await waitFor(() =>
      expect(screen.getByTestId('files-editor-path')).toHaveTextContent('notes.txt')
    );
    expect(apiMocks.readAgentSessionFile).toHaveBeenLastCalledWith('sess-1', 'notes.txt');
    expect(screen.getByTestId('files-editor')).toHaveValue('content:notes.txt');
    expect(screen.queryByTestId('files-editor-dirty')).not.toBeInTheDocument();
  });

  it('关闭按钮与 Escape 在无改动时调用 onClose，有未保存改动时先确认', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    await screen.findByTestId('files-entry-README.md');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    const editor = await openFileInEditor('README.md');
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('files-unsaved-warning')).toHaveTextContent('关闭面板');

    fireEvent.click(screen.getByTestId('files-unsaved-cancel'));
    expect(screen.queryByTestId('files-unsaved-warning')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('files-panel-close'));
    expect(screen.getByTestId('files-unsaved-warning')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('files-unsaved-discard-open'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('只读模式禁止保存并显示只读提示', async () => {
    renderPanel({ readOnly: true });
    const editor = await openFileInEditor('README.md');

    expect(screen.getByTestId('files-readonly-note')).toHaveTextContent('只读模式');
    expect(editor).toHaveAttribute('readonly');
    fireEvent.change(editor, { target: { value: 'read only change' } });
    const saveButton = screen.getByTestId('files-editor-save');
    expect(saveButton).toBeDisabled();
    fireEvent.click(saveButton);
    expect(apiMocks.writeAgentSessionFile).not.toHaveBeenCalled();
  });

  it('受保护与大文件错误显示在编辑器错误区且不崩溃', async () => {
    apiMocks.listAgentSessionFiles.mockResolvedValueOnce(
      makeFilesResponse('', [
        { path: '.env', name: '.env', kind: 'file', size: 10 },
        { path: 'big.txt', name: 'big.txt', kind: 'file', size: 600_000 }
      ])
    );
    apiMocks.readAgentSessionFile
      .mockRejectedValueOnce({ code: 'protected_file', status: 403, message: 'forbidden' })
      .mockRejectedValueOnce({ code: 'too_large', status: 413, message: 'too large' });
    renderPanel();

    fireEvent.click(await screen.findByTestId('files-entry-.env'));
    expect(await screen.findByTestId('files-editor-error')).toHaveTextContent(
      '该文件可能包含密钥或敏感配置，不能在此查看或保存'
    );
    expect(screen.getByTestId('files-editor-path')).toHaveTextContent('.env');
    expect(screen.queryByTestId('files-editor')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('files-entry-big.txt'));
    await waitFor(() =>
      expect(screen.getByTestId('files-editor-error')).toHaveTextContent(
        '文件过大（超过 512 KB），请在外部编辑器中处理'
      )
    );
    expect(screen.getByTestId('files-editor-path')).toHaveTextContent('big.txt');
    expect(screen.queryByTestId('files-editor')).not.toBeInTheDocument();
  });

  it('切换文件与卸载清理在途读取和保存响应', async () => {
    const readReadme = deferred<AgentSessionFileResponse>();
    const readNotes = deferred<AgentSessionFileResponse>();
    const pendingSave = deferred<AgentSessionFileWriteResponse>();
    apiMocks.readAgentSessionFile
      .mockReturnValueOnce(readReadme.promise)
      .mockReturnValueOnce(readNotes.promise);
    apiMocks.writeAgentSessionFile.mockReturnValueOnce(pendingSave.promise);
    const { props, unmount } = renderPanel();

    fireEvent.click(await screen.findByTestId('files-entry-README.md'));
    fireEvent.click(screen.getByTestId('files-entry-notes.txt'));
    expect(apiMocks.readAgentSessionFile).toHaveBeenCalledTimes(2);

    await act(async () => {
      readNotes.resolve(makeFileResponse('notes.txt'));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('files-editor-path')).toHaveTextContent('notes.txt');

    await act(async () => {
      readReadme.resolve(makeFileResponse('README.md', 'stale README'));
      await Promise.resolve();
    });
    expect(screen.getByTestId('files-editor-path')).toHaveTextContent('notes.txt');
    expect(screen.getByTestId('files-editor')).toHaveValue('content:notes.txt');

    fireEvent.change(screen.getByTestId('files-editor'), {
      target: { value: 'pending save content' }
    });
    fireEvent.click(screen.getByTestId('files-editor-save'));
    expect(apiMocks.writeAgentSessionFile).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      pendingSave.resolve({
        ok: true,
        file: { path: 'notes.txt', size: 19, hash: 'late-hash' }
      });
      await Promise.resolve();
    });
    expect(props.onChanged).not.toHaveBeenCalled();
  });
});

describe('MainSessionFilesPanel changes tab', () => {
  it('首次切到改动 tab 才加载 diff，支持逐文件切换、空补丁与刷新', async () => {
    const diffDeferred = deferred<AgentSessionDiffResponse>();
    const refreshDeferred = deferred<AgentSessionDiffResponse>();
    const patchA = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1 +1,2 @@',
      '-old',
      '+new',
      '+again'
    ].join('\n');
    const patchC = [
      'diff --git a/src/c.ts b/src/c.ts',
      '--- /dev/null',
      '+++ b/src/c.ts',
      '@@ -0,0 +1 @@',
      '+added'
    ].join('\n');
    apiMocks.getAgentSessionDiff
      .mockReturnValueOnce(diffDeferred.promise)
      .mockReturnValueOnce(refreshDeferred.promise);
    renderPanel();
    await screen.findByTestId('files-entry-README.md');

    expect(apiMocks.getAgentSessionDiff).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('files-tab-changes'));
    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledWith('sess-1');
    expect(screen.getByTestId('files-tab-changes')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('files-changes-loading')).toHaveTextContent('正在加载改动');
    expect(screen.getByTestId('files-changes-refresh')).toBeDisabled();

    await act(async () => {
      diffDeferred.resolve({
        ok: true,
        diff: {
          summary: '3 个文件有未提交改动',
          stat: ' src/a.ts | 3 +-',
          patch: patchA,
          truncated: false,
          files: [
            { path: 'src/a.ts', status: 'M', patch: patchA, patchTruncated: true },
            { path: 'bin.dat', status: '??', patch: '' },
            { path: 'src/c.ts', status: 'A', patch: patchC }
          ]
        }
      });
      await Promise.resolve();
    });

    const summary = await screen.findByTestId('files-changes-summary');
    expect(summary).toHaveTextContent('3 个文件有未提交改动');
    expect(summary).toHaveTextContent('src/a.ts | 3 +-');
    expect(screen.getByTestId('files-changes-list')).toHaveTextContent('src/a.ts');
    expect(screen.getByTestId('files-changes-file-src/a.ts')).toHaveTextContent('修改');
    expect(screen.getByTestId('files-changes-file-src/a.ts')).toHaveTextContent('+2');
    expect(screen.getByTestId('files-changes-file-src/a.ts')).toHaveTextContent('-1');
    expect(screen.getByTestId('files-changes-file-src/a.ts')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('files-changes-file-bin.dat')).toHaveTextContent('未跟踪');
    expect(screen.getByTestId('files-changes-file-bin.dat')).toHaveTextContent('+0');
    expect(screen.getByTestId('files-changes-patch')).toHaveTextContent('+again');
    expect(screen.getByTestId('files-changes-truncated')).toHaveTextContent('diff 过长已截断');

    fireEvent.click(screen.getByTestId('files-changes-file-bin.dat'));
    expect(screen.getByTestId('files-changes-no-patch')).toHaveTextContent(
      '该文件暂无文本 diff（可能是二进制、空文件或过大）'
    );
    expect(screen.queryByTestId('files-changes-patch')).not.toBeInTheDocument();
    expect(screen.queryByTestId('files-changes-truncated')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('files-changes-file-src/c.ts'));
    expect(screen.getByTestId('files-changes-file-src/c.ts')).toHaveTextContent('新增');
    expect(screen.getByTestId('files-changes-patch')).toHaveTextContent('+added');

    const refreshButton = screen.getByTestId('files-changes-refresh');
    fireEvent.click(refreshButton);
    expect(refreshButton).toBeDisabled();
    expect(refreshButton).toHaveAttribute('aria-busy', 'true');
    expect(refreshButton).toHaveTextContent('刷新中…');
    expect(screen.getByTestId('files-changes-loading')).toHaveTextContent('正在刷新改动');

    await act(async () => {
      refreshDeferred.resolve(
        makeDiffResponse({
          summary: '1 个文件有未提交改动',
          stat: ' src/new.ts | 1 +',
          truncated: true,
          files: [
            {
              path: 'src/new.ts',
              status: 'M',
              patch: 'diff --git a/src/new.ts b/src/new.ts\n+new line'
            }
          ]
        })
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByTestId('files-changes-summary')).toHaveTextContent('1 个文件有未提交改动')
    );
    expect(screen.getByTestId('files-changes-file-src/new.ts')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('files-changes-patch')).toHaveTextContent('+new line');
    expect(screen.getByTestId('files-changes-truncated')).toHaveTextContent('diff 过长已截断');
    expect(screen.getByTestId('files-changes-refresh')).toBeEnabled();
    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2);
  });

  it('改动加载失败显示中文错误和重试，重试后展示空态', async () => {
    apiMocks.getAgentSessionDiff
      .mockRejectedValueOnce(new Error('backend unavailable'))
      .mockResolvedValueOnce({
        ok: true,
        diff: {
          summary: '工作区暂无未提交改动',
          stat: '',
          patch: '',
          truncated: false,
          files: []
        }
      } satisfies AgentSessionDiffResponse);
    renderPanel();
    await screen.findByTestId('files-entry-README.md');
    fireEvent.click(screen.getByTestId('files-tab-changes'));

    const error = await screen.findByTestId('files-changes-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('加载改动失败，请重试');
    expect(error).not.toHaveTextContent('backend unavailable');

    fireEvent.click(screen.getByTestId('files-changes-retry'));
    expect(await screen.findByTestId('files-changes-empty')).toHaveTextContent(
      '工作区暂无未提交改动'
    );
    expect(screen.queryByTestId('files-changes-patch')).not.toBeInTheDocument();
    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2);
  });
});

describe('MainSessionFilesPanel responsive and CSS constraints', () => {
  it('窄屏全屏可纵向滚动且样式不包含颜色字面量', async () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/mainsession/sessionFiles.css'),
      'utf8'
    );
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('height: 100dvh');
    expect(css).toContain('overflow-x: hidden');
    expect(css).toContain('overflow-y: auto');
    expect(css).toMatch(/\.ao-files-panel\s*\{[\s\S]*min-width: 0/);
    expect(css).toContain('font-family: var(--ao-font-mono)');
    expect(css).toContain('box-shadow: var(--ao-focus-ring)');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);

    renderPanel();
    await screen.findByTestId('files-entry-README.md');
    expect(screen.getByTestId('main-session-files-panel')).toHaveClass('ao-modal--xl');
    expect(screen.getByTestId('files-panel-close')).toHaveFocus();
  });
});
