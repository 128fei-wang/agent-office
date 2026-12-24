import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiffViewer, type DiffSelection } from './DiffViewer';

const sampleDiff = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+++ not a file header
 const c = 4;`;

function SelectionHarness({
  diffText,
  onChange
}: {
  diffText: string;
  onChange: (selection: DiffSelection | null) => void;
}) {
  const [selection, setSelection] = useState<DiffSelection | null>(null);
  return (
    <>
      <DiffViewer
        diffText={diffText}
        selection={selection}
        onSelectionChange={(next) => {
          setSelection(next);
          onChange(next);
        }}
      />
      <output data-testid="selection-state">{JSON.stringify(selection)}</output>
    </>
  );
}

afterEach(() => {
  cleanup();
});

describe('DiffViewer', () => {
  it('解析文件、hunk 与新旧行号，并受控显示上层传入的 diff 文本', () => {
    const { rerender } = render(<DiffViewer diffText={sampleDiff} />);

    expect(screen.getByText('src/app.ts')).toBeInTheDocument();
    expect(screen.getByText('const b = 3;')).toBeInTheDocument();
    expect(screen.getByText('++ not a file header')).toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByText('-1')).toBeInTheDocument();
    expect(document.querySelectorAll('.ao-diff-row')).toHaveLength(5);

    const filtered = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,2 +1,3 @@
 const a = 1;
 const c = 4;
+const only = true;`;
    rerender(<DiffViewer diffText={filtered} />);

    expect(screen.queryByText('++ not a file header')).not.toBeInTheDocument();
    expect(screen.getAllByText('const c = 4;').length).toBeGreaterThan(0);
    expect(screen.getByText('const only = true;')).toBeInTheDocument();
  });

  it('点击与 Shift 点击选择新侧连续行范围', () => {
    const onChange = vi.fn<(selection: DiffSelection | null) => void>();
    render(<SelectionHarness diffText={sampleDiff} onChange={onChange} />);

    expect(screen.getByRole('listbox', { name: 'src/app.ts 差异行' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /第 2 行/ }));
    fireEvent.click(screen.getByRole('option', { name: /第 3 行/ }), { shiftKey: true });

    const selection = onChange.mock.calls.at(-1)?.[0];
    expect(selection).toMatchObject({
      file: 'src/app.ts',
      line: 2,
      lineEnd: 3,
      side: 'new'
    });
    expect(selection?.lineContent).toContain('const b = 3;');
    expect(selection?.lineContent).toContain('++ not a file header');
    expect(selection?.rowIds).toHaveLength(2);
    expect(screen.getByRole('option', { name: /第 2 行/ })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });

  it('支持 Enter 与 Space 键盘选择 diff 行', () => {
    const onChange = vi.fn<(selection: DiffSelection | null) => void>();
    render(<SelectionHarness diffText={sampleDiff} onChange={onChange} />);

    const lineTwo = screen.getByRole('option', { name: /第 2 行/ });
    const lineThree = screen.getByRole('option', { name: /第 3 行/ });
    lineTwo.focus();
    fireEvent.keyDown(lineTwo, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toMatchObject({ line: 2, lineEnd: 2 });

    fireEvent.keyDown(lineThree, { key: ' ' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1][0]).toMatchObject({ line: 3, lineEnd: 3 });
  });

  it('大文件默认折叠，并允许展开全部行', () => {
    const largeDiff = [
      'diff --git a/large.ts b/large.ts',
      '--- a/large.ts',
      '+++ b/large.ts',
      '@@ -0,0 +1,350 @@',
      ...Array.from({ length: 350 }, (_, index) => `+const line${index + 1} = ${index + 1};`)
    ].join('\n');

    render(<DiffViewer diffText={largeDiff} onSelectionChange={() => undefined} />);

    expect(screen.getAllByRole('option')).toHaveLength(180);
    const expandButton = screen.getByRole('button', { name: /展开此文件的其余 170 行/ });
    fireEvent.click(expandButton);
    expect(screen.getAllByRole('option')).toHaveLength(350);
  });

  it('4 位行号按该文件最大行号位数加宽行号列', () => {
    const largeLineNumberDiff = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1998,3 +1998,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 4;`;

    render(<DiffViewer diffText={largeLineNumberDiff} />);

    const listbox = screen.getByRole('listbox');
    expect(listbox.style.getPropertyValue('--ao-diff-num-width')).toBe('4.2ch');
  });

  it('3 位以内行号保持默认列宽，多文件时各自独立计算', () => {
    const twoFileDiff = `diff --git a/small.ts b/small.ts
--- a/small.ts
+++ b/small.ts
@@ -1,2 +1,2 @@
 const a = 1;
-const b = 2;
+const b = 3;
diff --git a/big.ts b/big.ts
--- a/big.ts
+++ b/big.ts
@@ -12345,2 +12345,2 @@
 const c = 4;
 const d = 5;`;

    render(<DiffViewer diffText={twoFileDiff} />);

    const listboxes = screen.getAllByRole('listbox');
    expect(listboxes).toHaveLength(2);
    expect(listboxes[0].style.getPropertyValue('--ao-diff-num-width')).toBe('3.2ch');
    expect(listboxes[1].style.getPropertyValue('--ao-diff-num-width')).toBe('5.2ch');
  });

  it('行号列样式使用动态宽度令牌并禁止换行', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/components/review/review.css'), 'utf8');
    const rule = css.match(/\.ao-diff-row__num\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('var(--ao-diff-num-width');
    expect(rule).toContain('white-space: nowrap');
  });
});
