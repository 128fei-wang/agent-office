import { describe, expect, it } from 'vitest';
import type { AgentSessionDiff, AgentSessionFileEntry } from '../../api/types';
import {
  MAX_FILE_CONTENT_BYTES,
  countPatchLines,
  diffFileStatusLabel,
  extractFileErrorCode,
  extractFilePatch,
  filterVisibleTree,
  flattenVisibleEntries,
  formatFileError,
  formatFileSize,
  isFileDirty,
  joinEntryPath,
  languageLabel,
  mergeTreeChildren,
  normalizeDiffResponse,
  normalizeFileResponse,
  normalizeFilesResponse,
  parentPathOf,
  sortEntries,
  validateNewContent,
  type SessionFileTreeMap
} from './sessionFilesUtils';

describe('sessionFilesUtils normalization', () => {
  it('normalizeFilesResponse 过滤非法条目并归一化安全字段', () => {
    expect(normalizeFilesResponse(null)).toBeNull();
    expect(normalizeFilesResponse([])).toBeNull();
    expect(normalizeFilesResponse('bad')).toBeNull();

    const result = normalizeFilesResponse({
      ok: true,
      sessionId: ' sess-1 ',
      path: '/src/',
      truncated: 1,
      limit: '25',
      entries: [
        { path: 'src/app.ts', name: 'app.ts', kind: 'file', size: '12' },
        { path: 'src', name: 'src', kind: 'dir', size: 99 },
        { path: '../escape', name: 'escape', kind: 'file' },
        { path: '/abs', name: 'abs', kind: 'file' },
        { path: 'link', name: 'link', kind: 'symlink' },
        { path: '', name: 'none', kind: 'file' },
        { path: 'src/name.ts', name: 'src/name.ts', kind: 'file' },
        { path: 'src/size.ts', name: 'size.ts', kind: 'file', size: -2 },
        null
      ]
    });

    expect(result).toEqual({
      ok: true,
      sessionId: 'sess-1',
      path: 'src',
      entries: [
        { path: 'src/app.ts', name: 'app.ts', kind: 'file', size: 12 },
        { path: 'src', name: 'src', kind: 'dir' },
        { path: 'src/size.ts', name: 'size.ts', kind: 'file' }
      ],
      truncated: false,
      limit: 25
    });

    expect(normalizeFilesResponse({ sessionId: 's', entries: 'bad' })).toMatchObject({
      entries: [],
      path: '',
      truncated: false
    });
  });

  it('normalizeFileResponse 校验 path/content/hash 并补全 UTF-8 大小', () => {
    expect(normalizeFileResponse(null)).toBeNull();
    expect(normalizeFileResponse({})).toBeNull();
    expect(
      normalizeFileResponse({
        file: { path: 'src/a.ts', content: 123, size: 1, hash: 'abc' }
      })
    ).toBeNull();
    expect(
      normalizeFileResponse({
        file: { path: 'src/a.ts', content: 'ok', size: 2, hash: '   ' }
      })
    ).toBeNull();

    const result = normalizeFileResponse({
      ok: true,
      sessionId: ' sess-1 ',
      file: {
        path: 'src/你好.ts',
        content: '你好',
        size: 'invalid',
        hash: ' hash-1 ',
        language: ' typescript '
      }
    });

    expect(result).toEqual({
      ok: true,
      sessionId: 'sess-1',
      file: {
        path: 'src/你好.ts',
        content: '你好',
        size: 6,
        hash: 'hash-1',
        language: 'typescript'
      }
    });
  });

  it('normalizeDiffResponse 返回安全默认并过滤非法 diff 文件', () => {
    expect(normalizeDiffResponse(null)).toBeNull();
    expect(normalizeDiffResponse([])).toBeNull();
    expect(normalizeDiffResponse({ ok: true })).toBeNull();

    const result = normalizeDiffResponse({
      ok: true,
      diff: {
        summary: ' 2 个文件 ',
        stat: ' a.ts | 2 +- ',
        patch: 'diff --git a/a.ts b/a.ts',
        truncated: 1,
        files: [
          {
            path: 'src/a.ts',
            status: ' M ',
            patch: '+a',
            patchTruncated: true,
            additions: '3',
            deletions: -1
          },
          { path: '../outside', status: 'M' },
          { path: 'bin.dat', patch: '', patchTruncated: false, additions: null },
          null
        ]
      }
    });

    expect(result).toEqual({
      ok: true,
      diff: {
        summary: '2 个文件',
        stat: 'a.ts | 2 +-',
        patch: 'diff --git a/a.ts b/a.ts',
        truncated: false,
        files: [
          {
            path: 'src/a.ts',
            status: 'M',
            patch: '+a',
            patchTruncated: true,
            additions: 3
          },
          {
            path: 'bin.dat',
            patch: '',
            patchTruncated: false,
            additions: null
          }
        ]
      }
    });
  });
});

describe('sessionFilesUtils tree helpers', () => {
  const appFile: AgentSessionFileEntry = {
    path: 'src/app.ts',
    name: 'app.ts',
    kind: 'file',
    size: 120
  };
  const componentsDir: AgentSessionFileEntry = {
    path: 'src/components',
    name: 'components',
    kind: 'dir'
  };
  const buttonFile: AgentSessionFileEntry = {
    path: 'src/components/Button.tsx',
    name: 'Button.tsx',
    kind: 'file',
    size: 300
  };
  const srcDir: AgentSessionFileEntry = { path: 'src', name: 'src', kind: 'dir' };
  const docsDir: AgentSessionFileEntry = { path: 'docs', name: 'docs', kind: 'dir' };
  const readmeFile: AgentSessionFileEntry = {
    path: 'README.md',
    name: 'README.md',
    kind: 'file',
    size: 20
  };

  const treeMap: SessionFileTreeMap = {
    '': [srcDir, docsDir, readmeFile],
    src: [componentsDir, appFile],
    'src/components': [buttonFile],
    docs: []
  };

  it('joinEntryPath / parentPathOf 处理目录边界', () => {
    expect(joinEntryPath('', 'README.md')).toBe('README.md');
    expect(joinEntryPath('src/', '/app.ts')).toBe('src/app.ts');
    expect(joinEntryPath('src', '')).toBe('src');
    expect(joinEntryPath('src', '../app.ts')).toBe('');
    expect(parentPathOf('src/components/Button.tsx')).toBe('src/components');
    expect(parentPathOf('README.md')).toBe('');
    expect(parentPathOf('src/')).toBe('');
  });

  it('sortEntries 目录优先、名称大小写不敏感且不修改原数组', () => {
    const input: AgentSessionFileEntry[] = [
      { path: 'z.ts', name: 'z.ts', kind: 'file' },
      { path: 'B.ts', name: 'B.ts', kind: 'file' },
      { path: 'src', name: 'src', kind: 'dir' },
      { path: 'a.ts', name: 'a.ts', kind: 'file' },
      { path: 'Docs', name: 'Docs', kind: 'dir' }
    ];
    expect(sortEntries(input).map((entry) => entry.path)).toEqual([
      'Docs',
      'src',
      'a.ts',
      'B.ts',
      'z.ts'
    ]);
    expect(input.map((entry) => entry.path)).toEqual(['z.ts', 'B.ts', 'src', 'a.ts', 'Docs']);
  });

  it('mergeTreeChildren 合并节点并排序', () => {
    const next = mergeTreeChildren({ '': [readmeFile] }, 'src/', [appFile, componentsDir]);
    expect(next['']?.map((entry) => entry.path)).toEqual(['README.md']);
    expect(next.src?.map((entry) => entry.path)).toEqual(['src/components', 'src/app.ts']);
    expect(next['']).toEqual([readmeFile]);
  });

  it('filterVisibleTree 保留匹配项及祖先目录', () => {
    const visible = filterVisibleTree(treeMap, 'BUTTON');
    expect(visible['']?.map((entry) => entry.path)).toEqual(['src']);
    expect(visible.src?.map((entry) => entry.path)).toEqual(['src/components']);
    expect(visible['src/components']?.map((entry) => entry.path)).toEqual([
      'src/components/Button.tsx'
    ]);
    expect(visible.docs).toBeUndefined();
    expect(filterVisibleTree(treeMap, '')).toEqual({
      '': [docsDir, srcDir, readmeFile],
      src: [componentsDir, appFile],
      'src/components': [buttonFile],
      docs: []
    });
  });

  it('flattenVisibleEntries 按展开状态懒展开并按搜索过滤', () => {
    const collapsed = flattenVisibleEntries(new Set<string>(), treeMap);
    expect(collapsed.map((row) => row.entry.path)).toEqual(['docs', 'src', 'README.md']);
    expect(collapsed.find((row) => row.entry.path === 'src')).toMatchObject({
      depth: 0,
      expanded: false,
      hasLoadedChildren: true
    });

    const expanded = flattenVisibleEntries(new Set(['src']), treeMap);
    expect(expanded.map((row) => row.entry.path)).toEqual([
      'docs',
      'src',
      'src/components',
      'src/app.ts',
      'README.md'
    ]);
    expect(expanded.find((row) => row.entry.path === 'src/app.ts')).toMatchObject({
      depth: 1,
      expanded: false
    });

    const filtered = flattenVisibleEntries(new Set<string>(), treeMap, 'button');
    expect(filtered.map((row) => row.entry.path)).toEqual([
      'src',
      'src/components',
      'src/components/Button.tsx'
    ]);
    expect(filtered[0]).toMatchObject({ depth: 0, expanded: true, hasLoadedChildren: true });
    expect(filtered[1]).toMatchObject({ depth: 1, expanded: true, hasLoadedChildren: true });
    expect(flattenVisibleEntries(new Set<string>(), treeMap, 'missing')).toEqual([]);
  });
});

describe('sessionFilesUtils editor helpers', () => {
  it('languageLabel 与 formatFileSize 输出稳定文案', () => {
    expect(languageLabel('typescript')).toBe('TypeScript');
    expect(languageLabel('src/App.TSX')).toBe('TypeScript');
    expect(languageLabel('README.md')).toBe('Markdown');
    expect(languageLabel('Makefile')).toBe('文本');
    expect(languageLabel('')).toBe('文本');

    expect(formatFileSize(0)).toBe('0 B');
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(512 * 1024)).toBe('512 KB');
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });

  it('isFileDirty 与 validateNewContent 校验未保存状态和 512KB 上限', () => {
    expect(isFileDirty('same', 'same')).toBe(false);
    expect(isFileDirty('changed', 'same')).toBe(true);

    expect(validateNewContent('ok')).toBe('');
    expect(validateNewContent('bad\0content')).toBe('不能保存包含空字符的二进制内容');
    expect(validateNewContent('a'.repeat(MAX_FILE_CONTENT_BYTES))).toBe('');
    expect(validateNewContent('中'.repeat(174763))).toBe(
      '文件过大（超过 512 KB），请在外部编辑器中处理'
    );
  });

  it('formatFileError 映射全部文件错误码并提供中文 fallback', () => {
    const cases: Array<[string, string]> = [
      ['file_changed', '文件已被外部修改，请重新加载后再保存'],
      ['protected_file', '该文件可能包含密钥或敏感配置，不能在此查看或保存'],
      ['too_large', '文件过大（超过 512 KB），请在外部编辑器中处理'],
      ['binary_file', '暂不支持在二进制/非 UTF-8 文件中编辑'],
      ['not_found', '文件不存在或已被删除'],
      ['missing_parent', '上级目录不存在'],
      ['bad_path', '不允许访问工作区之外的路径'],
      ['workspace_required', '当前会话未关联工作区'],
      ['session_archived', '会话已归档，取消归档后才能保存'],
      ['is_directory', '目标是一个目录']
    ];

    for (const [code, message] of cases) {
      expect(extractFileErrorCode({ ok: false, code, error: 'backend error' })).toBe(code);
      expect(formatFileError({ ok: false, code, error: 'backend error' }, '保存失败')).toBe(
        message
      );
    }

    expect(formatFileError({ status: 409, message: 'conflict' }, '保存失败')).toBe(
      '文件已被外部修改，请重新加载后再保存'
    );
    expect(extractFileErrorCode(new Error('too_large (413)：too big'))).toBe('too_large');
    expect(formatFileError(new Error('服务端拒绝保存'), '保存失败')).toBe('服务端拒绝保存');
    expect(formatFileError(new Error('backend unavailable'), '保存失败')).toBe('保存失败');
    expect(formatFileError('unknown failure')).toBe('操作失败，请重试');
  });
});

describe('sessionFilesUtils diff helpers', () => {
  it('extractFilePatch 优先 file.patch，否则从整包 diff.patch 切片', () => {
    const fullPatch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '-old',
      '+new',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '-before',
      '+after'
    ].join('\n');
    const diff: AgentSessionDiff = {
      patch: fullPatch,
      files: [
        { path: 'src/a.ts', patch: 'custom file patch' },
        { path: 'src/b.ts', patch: '' }
      ]
    };

    expect(extractFilePatch(diff, 'src/a.ts')).toBe('custom file patch');
    expect(extractFilePatch(diff, 'src/b.ts')).toBe(
      [
        'diff --git a/src/b.ts b/src/b.ts',
        '--- a/src/b.ts',
        '+++ b/src/b.ts',
        '-before',
        '+after'
      ].join('\n')
    );
    expect(extractFilePatch(diff, 'src/missing.ts')).toBe('');
    expect(extractFilePatch(null, 'src/a.ts')).toBe('');
  });

  it('extractFilePatch 简单匹配含空格、方括号等特殊字符的路径', () => {
    const specialPath = 'src/[slug]/my file (1).ts';
    const patch = [
      `diff --git a/${specialPath} b/${specialPath}`,
      `--- a/${specialPath}`,
      `+++ b/${specialPath}`,
      '+special',
      'diff --git "a/src/another file.ts" "b/src/another file.ts"',
      '+quoted'
    ].join('\n');

    expect(extractFilePatch({ files: [], patch }, specialPath)).toBe(
      [
        `diff --git a/${specialPath} b/${specialPath}`,
        `--- a/${specialPath}`,
        `+++ b/${specialPath}`,
        '+special'
      ].join('\n')
    );
    expect(extractFilePatch({ files: [], patch }, 'src/another file.ts')).toBe(
      `diff --git "a/src/another file.ts" "b/src/another file.ts"\n+quoted`
    );
  });

  it('diffFileStatusLabel 与 countPatchLines 统计准确', () => {
    expect(diffFileStatusLabel('M')).toBe('修改');
    expect(diffFileStatusLabel('A')).toBe('新增');
    expect(diffFileStatusLabel('D')).toBe('删除');
    expect(diffFileStatusLabel('??')).toBe('未跟踪');
    expect(diffFileStatusLabel('R')).toBe('重命名');
    expect(diffFileStatusLabel('AM')).toBe('AM');
    expect(diffFileStatusLabel('')).toBe('');

    const patch = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,2 +1,4 @@',
      '-remove me',
      '+add one',
      '+add two',
      '++add literal plus',
      '\\ No newline at end of file'
    ].join('\n');
    expect(countPatchLines(patch)).toEqual({ additions: 3, deletions: 1 });
    expect(countPatchLines('')).toEqual({ additions: 0, deletions: 0 });
  });
});
