import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownMessage } from './MarkdownMessage';

function setClipboard(value: unknown) {
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value
  });
}

beforeEach(() => {
  setClipboard(undefined);
});

afterEach(() => {
  cleanup();
  setClipboard(undefined);
});

describe('MarkdownMessage', () => {
  it('renders raw HTML as text and never injects script or image elements', () => {
    const { container } = render(
      <MarkdownMessage text={'<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">'} />
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container).toHaveTextContent('<script>alert(1)</script>');
    expect(container).toHaveTextContent('<img src=x onerror="alert(2)">');
  });

  it('opens safe links in a new tab and keeps dangerous protocols as plain text', () => {
    const { container } = render(
      <MarkdownMessage
        text={'[ok](https://example.com) [x](javascript:alert(1)) [d](data:text/html,hi)'}
      />
    );

    const link = screen.getByRole('link', { name: 'ok' });
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.queryByRole('link', { name: 'x' })).not.toBeInTheDocument();
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container).toHaveTextContent('[x](javascript:alert(1))');
    expect(container).toHaveTextContent('[d](data:text/html,hi)');
  });

  it('renders fenced code with a language label and an internal horizontal scroll container', () => {
    const { container } = render(
      <MarkdownMessage text={'```typescript\nconst value = "x".repeat(400);\n```'} />
    );

    expect(screen.getByTestId('markdown-code-language')).toHaveTextContent('typescript');
    const pre = container.querySelector('pre.ao-markdown-code-scroll');
    expect(pre).not.toBeNull();
    expect(pre).toHaveAttribute('tabindex', '0');
    expect(pre?.querySelector('code.ao-markdown-code')).toHaveTextContent(
      'const value = "x".repeat(400);'
    );
    expect(container.querySelector('.ao-markdown-code-block')).toHaveClass(
      'ao-markdown-code-block'
    );
  });

  it('renders aligned GFM tables inside a horizontally scrollable wrapper', () => {
    const { container } = render(
      <MarkdownMessage
        text={[
          '| 名称 | 说明 |',
          '| :--- | ---: |',
          '| **Alpha** | [`docs`](https://example.com) |',
          '| 缺少列 |'
        ].join('\n')}
      />
    );

    const wrapper = container.querySelector('.ao-md-table-wrap');
    expect(wrapper).not.toBeNull();
    expect(wrapper).toHaveAttribute('tabindex', '0');
    expect(wrapper).toHaveAttribute('aria-label', 'Markdown 表格');
    const table = screen.getByRole('table');
    const headers = table.querySelectorAll('thead th');
    expect(headers).toHaveLength(2);
    expect(headers[0]).toHaveTextContent('名称');
    expect(headers[0]).toHaveStyle({ textAlign: 'left' });
    expect(headers[1]).toHaveStyle({ textAlign: 'right' });
    expect(screen.getByText('Alpha').tagName).toBe('STRONG');
    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    const bodyRows = table.querySelectorAll('tbody tr');
    expect(bodyRows).toHaveLength(2);
    expect(bodyRows[1].querySelectorAll('td')).toHaveLength(2);
    expect(bodyRows[1].querySelectorAll('td')[1].textContent).toBe('');
  });

  it('renders safe images lazily without a referrer and escapes alt/title text', () => {
    const { container } = render(
      <MarkdownMessage
        text={'![安全 <img src=x onerror="alert(1)">](https://cdn.example.com/a.png "说明 <b>")'}
      />
    );

    const image = screen.getByRole('img', { name: '安全 <img src=x onerror="alert(1)">' });
    expect(image).toHaveClass('ao-markdown-image');
    expect(image).toHaveAttribute('src', 'https://cdn.example.com/a.png');
    expect(image).toHaveAttribute('alt', '安全 <img src=x onerror="alert(1)">');
    expect(image).toHaveAttribute('title', '说明 <b>');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelectorAll('img')).toHaveLength(1);
  });

  it('degrades unsafe image protocols to plain text without img or clickable links', () => {
    const { container } = render(
      <MarkdownMessage
        text={[
          '![js](javascript:alert(1))',
          '![data](data:image/png;base64,AA)',
          '![file](file:///tmp/a.png)',
          '![relative](../secret.png)'
        ].join(' ')}
      />
    );

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container).toHaveTextContent('![js](javascript:alert(1))');
    expect(container).toHaveTextContent('![data](data:image/png;base64,AA)');
    expect(container).toHaveTextContent('![file](file:///tmp/a.png)');
    expect(container).toHaveTextContent('![relative](../secret.png)');
  });

  it('does not parse markdown tables inside fenced code blocks', () => {
    const { container } = render(
      <MarkdownMessage text={'```md\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```'} />
    );

    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('.ao-md-table-wrap')).toBeNull();
    expect(screen.getByTestId('markdown-code-block')).toHaveTextContent(
      '| a | b | | --- | --- | | 1 | 2 |'
    );
  });

  it('shows copying, success, and prevents duplicate clipboard writes', async () => {
    let resolveCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        })
    );
    setClipboard({ writeText });
    render(<MarkdownMessage text={'```ts\nconst answer = 42;\n```'} />);

    const button = screen.getByRole('button', { name: '复制代码' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveTextContent('复制中…');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('const answer = 42;');

    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledTimes(1);

    resolveCopy();
    await waitFor(() => expect(button).toHaveTextContent('已复制'));
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-label', '代码已复制');
  });

  it('reports clipboard failure and allows a retry', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('denied'))
      .mockResolvedValueOnce(undefined);
    setClipboard({ writeText });
    render(<MarkdownMessage text={'```md\n# 代码\n```'} />);

    const button = screen.getByRole('button', { name: '复制代码' });
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveTextContent('复制失败'));
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-label', '复制失败，重试复制代码');

    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveTextContent('已复制'));
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it('degrades without throwing when the clipboard API is unavailable', async () => {
    setClipboard(undefined);
    render(<MarkdownMessage text={'```\nplain code\n```'} />);

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }));
    await waitFor(() => expect(screen.getByRole('button')).toHaveTextContent('复制失败'));
    expect(screen.getByRole('button')).toBeEnabled();
  });

  it('renders headings, quotes, lists, rules, and 20k-character content', () => {
    const longText = '长文本'.repeat(7_000);
    const { container } = render(
      <MarkdownMessage
        text={`# 标题\n\n> 引用内容\n\n- **粗体**\n- 第二项\n\n---\n\n${longText}`}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: '标题' })).toBeInTheDocument();
    expect(container.querySelector('blockquote.ao-markdown-blockquote')).toHaveTextContent(
      '引用内容'
    );
    expect(container.querySelectorAll('ul.ao-markdown-list > li')).toHaveLength(2);
    expect(container.querySelector('hr.ao-markdown-hr')).not.toBeNull();
    expect(container.textContent).toContain(longText);
  });

  it('uses a React renderer without dangerouslySetInnerHTML and constrains media on narrow pages', () => {
    const source = readFileSync('src/components/stream/MarkdownMessage.tsx', 'utf8');
    const css = readFileSync('src/components/stream/stream.css', 'utf8');

    expect(source).not.toContain('dangerouslySetInnerHTML');
    expect(css).toMatch(/\.ao-md-table-wrap\s*\{[^}]*max-width:\s*100%/);
    expect(css).toMatch(/\.ao-md-table-wrap\s*\{[^}]*overflow-x:\s*auto/);
    expect(css).toMatch(/\.ao-markdown-image\s*\{[^}]*max-width:\s*100%[^}]*height:\s*auto/);
  });
});
