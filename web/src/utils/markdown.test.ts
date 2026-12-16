import { describe, expect, it } from 'vitest';
import { isSafeMarkdownHref, parseMarkdown } from './markdown';

describe('parseMarkdown', () => {
  it('tolerates empty and non-string input', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown(null as unknown as string)).toEqual([]);
    expect(parseMarkdown(123 as unknown as string)).toEqual([]);
  });

  it('parses headings 1-4 and preserves paragraph line breaks', () => {
    const blocks = parseMarkdown('# 一级\n\n#### 四级\n\n第一行\n第二行');

    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(blocks[1]).toMatchObject({ type: 'heading', level: 4 });
    expect(blocks[2]).toEqual({
      type: 'paragraph',
      inlines: [{ type: 'text', text: '第一行' }, { type: 'br' }, { type: 'text', text: '第二行' }]
    });
  });

  it('parses strong, italic, inline code, and keeps snake_case identifiers intact', () => {
    const [paragraph] = parseMarkdown(
      '**粗体** 与 *斜体* 和 _斜体二_、`const_value` 以及 snake_case_name'
    );
    expect(paragraph.type).toBe('paragraph');
    if (paragraph.type !== 'paragraph') return;

    expect(paragraph.inlines).toEqual(
      expect.arrayContaining([
        {
          type: 'strong',
          children: [{ type: 'text', text: '粗体' }]
        },
        {
          type: 'em',
          children: [{ type: 'text', text: '斜体' }]
        },
        {
          type: 'em',
          children: [{ type: 'text', text: '斜体二' }]
        },
        { type: 'code', text: 'const_value' }
      ])
    );
    const plain = paragraph.inlines
      .filter((inline) => inline.type === 'text')
      .map((inline) => inline.text)
      .join('');
    expect(plain).toContain('snake_case_name');
  });

  it('only creates links for http, https, and mailto protocols', () => {
    const [paragraph] = parseMarkdown(
      '[ok](https://example.com/a_(b)) [mail](mailto:a@example.com) [js](javascript:alert(1)) [data](data:text/html,x) [vb](vbscript:msgbox(1))'
    );
    expect(paragraph.type).toBe('paragraph');
    if (paragraph.type !== 'paragraph') return;

    const links = paragraph.inlines.filter((inline) => inline.type === 'link');
    expect(links).toEqual([
      {
        type: 'link',
        href: 'https://example.com/a_(b)',
        children: [{ type: 'text', text: 'ok' }]
      },
      {
        type: 'link',
        href: 'mailto:a@example.com',
        children: [{ type: 'text', text: 'mail' }]
      }
    ]);
    const plain = paragraph.inlines
      .filter((inline) => inline.type === 'text')
      .map((inline) => inline.text)
      .join('');
    expect(plain).toContain('[js](javascript:alert(1))');
    expect(plain).toContain('[data](data:text/html,x)');
    expect(plain).toContain('[vb](vbscript:msgbox(1))');

    expect(isSafeMarkdownHref('https://example.com')).toBe(true);
    expect(isSafeMarkdownHref('HTTP://EXAMPLE.COM')).toBe(true);
    expect(isSafeMarkdownHref('mailto:test@example.com')).toBe(true);
    expect(isSafeMarkdownHref('javascript:alert(1)')).toBe(false);
    expect(isSafeMarkdownHref('data:text/html,hi')).toBe(false);
    expect(isSafeMarkdownHref('https://example.com bad')).toBe(false);
  });

  it('parses fenced code with a language label and tolerates an unclosed fence', () => {
    const blocks = parseMarkdown(
      '```ts\nconst value = "**not bold**";\n```\n\n```\nunclosed\n**still code**'
    );

    expect(blocks).toEqual([
      {
        type: 'code',
        language: 'ts',
        code: 'const value = "**not bold**";'
      },
      {
        type: 'code',
        language: '',
        code: 'unclosed\n**still code**'
      }
    ]);
  });

  it('parses unordered and ordered lists into separate blocks', () => {
    const blocks = parseMarkdown('- 第一项\n* **第二项**\n\n1. 有序一\n2. 有序二');

    expect(blocks[0]).toEqual({
      type: 'list',
      ordered: false,
      items: [
        [{ type: 'text', text: '第一项' }],
        [{ type: 'strong', children: [{ type: 'text', text: '第二项' }] }]
      ]
    });
    expect(blocks[1]).toEqual({
      type: 'list',
      ordered: true,
      items: [[{ type: 'text', text: '有序一' }], [{ type: 'text', text: '有序二' }]]
    });
  });

  it('parses blockquotes recursively and horizontal rules', () => {
    const blocks = parseMarkdown('> # 引用标题\n> 引用正文\n\n---\n\n结束');

    expect(blocks[0]).toMatchObject({
      type: 'blockquote',
      blocks: [{ type: 'heading', level: 1 }, { type: 'paragraph' }]
    });
    expect(blocks[1]).toEqual({ type: 'hr' });
    expect(blocks[2]).toMatchObject({ type: 'paragraph' });
  });

  it('keeps raw HTML and dangerous links as literal text', () => {
    const blocks = parseMarkdown(
      '<script>alert(1)</script>\n\n<img src=x onerror="alert(2)"> [x](javascript:alert(3))'
    );
    const serialized = JSON.stringify(blocks);

    expect(serialized).toContain('<script>alert(1)</script>');
    expect(serialized).toContain('<img src=x onerror=\\"alert(2)\\">');
    expect(serialized).toContain('[x](javascript:alert(3))');
    expect(serialized).not.toContain('"type":"html"');
    expect(serialized).not.toContain('"type":"link"');
  });

  it('tolerates unclosed emphasis and very long deterministic input', () => {
    const longText = 'x'.repeat(20_000);
    const source = `**未闭合\n\n${longText} *未闭合斜体`;
    const first = parseMarkdown(source);
    const second = parseMarkdown(source);

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).toContain('**未闭合');
    expect(JSON.stringify(first).length).toBeGreaterThan(20_000);
  });

  it('normalizes CRLF and keeps multiple paragraphs separated', () => {
    const blocks = parseMarkdown('第一段\r\n仍属第一段\r\n\r\n第二段');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      type: 'paragraph',
      inlines: [
        { type: 'text', text: '第一段' },
        { type: 'br' },
        { type: 'text', text: '仍属第一段' }
      ]
    });
    expect(blocks[1]).toMatchObject({
      type: 'paragraph',
      inlines: [{ type: 'text', text: '第二段' }]
    });
  });
});
